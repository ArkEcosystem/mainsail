import type { Contracts } from "@mainsail/contracts";
import type { Interfaces, Service as WebSocketService } from "@mainsail/p2p-websocket";

import { Identifiers } from "@mainsail/constants";
import { injectable } from "@mainsail/container";
import { Providers } from "@mainsail/kernel";
import { assert, IpAddress } from "@mainsail/utils";
import Joi from "joi";

import { Broadcaster } from "./broadcaster.js";
import { DialQueue } from "./dial-queue.js";
import { BlockDownloader, MessageDownloader, ProposalDownloader } from "./downloader/index.js";
import { HeaderService } from "./header-service.js";
import { Header } from "./header.js";
import { Logger } from "./logger.js";
import {
	HeaderHandleReceiveMiddleware,
	HeaderIncludeReceiveMiddleware,
	HeaderIncludeSendMiddleware,
	ValidateReceiveMiddleware,
	ValidateSendMiddleware,
} from "./middleware/index.js";
import { PeerCommunicator } from "./peer-communicator.js";
import { PeerDiscoverer } from "./peer-discoverer.js";
import { PeerDisposer } from "./peer-disposer.js";
import { PeerIpVerifier } from "./peer-ip-verifier.js";
import { PeerProcessor } from "./peer-processor.js";
import { PeerRepository } from "./peer-repository.js";
import { PeerVerifier } from "./peer-verifier.js";
import { Peer } from "./peer.js";
import { PendingCommits } from "./pending-commits.js";
import {
	GetApiNodesRoute,
	GetBlocksRoute,
	GetMessagesRoute,
	GetPeersRoute,
	GetProposalRoute,
	GetStatusRoute,
	PostMessageRoute,
	PostProposalRoute,
} from "./routes/index.js";
import { Seeds } from "./seeds.js";
import { Service } from "./service.js";

// Requires the @mainsail/p2p-websocket service provider to be registered first.
@injectable()
export class ServiceProvider extends Providers.ServiceProvider {
	public async register(): Promise<void> {
		this.app.bind(Identifiers.P2P.Logger).to(Logger).inSingletonScope();
		this.app.bind(Identifiers.P2P.Peer.Repository).to(PeerRepository).inSingletonScope();
		this.app.bind(Identifiers.P2P.Peer.Communicator).to(PeerCommunicator).inSingletonScope();
		this.app.bind(Identifiers.P2P.Peer.Disposer).to(PeerDisposer).inSingletonScope();
		this.app.bind(Identifiers.P2P.Peer.Discoverer).to(PeerDiscoverer).inSingletonScope();
		this.app.bind(Identifiers.P2P.Peer.Processor).to(PeerProcessor).inSingletonScope();
		this.app.bind(Identifiers.P2P.Peer.Verifier).to(PeerVerifier).inSingletonScope();
		this.app.bind(Identifiers.P2P.Peer.Seeds).to(Seeds).inSingletonScope();
		this.app.bind(Identifiers.P2P.Peer.DialQueue).to(DialQueue).inSingletonScope();
		// Also runs on the transport after its own verifiers (ban list, duplicate address), before the handshake.
		this.app.bind(Identifiers.P2P.Peer.IpVerifier).to(PeerIpVerifier).inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.Connection.Verifiers).toService(Identifiers.P2P.Peer.IpVerifier);
		// The seeds are connected with however many of them share a subnet.
		this.app
			.bind<Interfaces.SubnetLimitExemption>(Identifiers.P2P.WebSocket.Connection.SubnetLimitExemption)
			.toConstantValue({
				isExempt: (ip) => this.app.get<Contracts.P2PService.Seeds>(Identifiers.P2P.Peer.Seeds).isSeed(ip),
			});
		this.app.bind(Identifiers.P2P.PendingCommits).to(PendingCommits).inSingletonScope();
		this.app.bind<() => Header>(Identifiers.P2P.Header.Factory).toFactory(() => () => this.app.resolve(Header));
		this.app.bind(Identifiers.P2P.Header.Service).to(HeaderService).inSingletonScope();
		// All run after the transport's codec middleware: the request is decoded and the response not yet
		// encoded. The validation comes first, so the steps after it and the route see checked data only.
		this.app.bind(Identifiers.P2P.WebSocket.ReceiveMiddleware).to(ValidateReceiveMiddleware).inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.ReceiveMiddleware).to(HeaderHandleReceiveMiddleware).inSingletonScope();
		this.app
			.bind(Identifiers.P2P.WebSocket.ReceiveMiddleware)
			.to(HeaderIncludeReceiveMiddleware)
			.inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.SendMiddleware).to(HeaderIncludeSendMiddleware).inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.SendMiddleware).to(ValidateSendMiddleware).inSingletonScope();
		this.app.bind(Identifiers.P2P.Downloader.Block).to(BlockDownloader).inSingletonScope();
		this.app.bind(Identifiers.P2P.Downloader.Proposal).to(ProposalDownloader).inSingletonScope();
		this.app.bind(Identifiers.P2P.Downloader.Message).to(MessageDownloader).inSingletonScope();

		// Peers are assumed to listen on the same port we do; it is configured on the transport.
		this.app.bind<(ip: string) => Peer>(Identifiers.P2P.Peer.Factory).toFactory(() => (ip: string) => {
			const sanitizedIp = IpAddress.sanitizeRemoteAddress(ip);
			assert.string(sanitizedIp);

			return this.app
				.resolve(Peer)
				.init(sanitizedIp, Number(this.#transportConfiguration().getRequired<number>("server.port")));
		});

		this.app.bind(Identifiers.P2P.Broadcaster).to(Broadcaster).inSingletonScope();

		// Booted by the bootstrapper once the node can answer peers; it also starts the transport.
		this.app.bind(Identifiers.P2P.Service).to(Service).inSingletonScope();
	}

	// Routes are resolved here rather than injected into the router: they need consensus, which needs
	// the broadcaster and thereby the transport, so an eager binding would form a cycle.
	public async boot(): Promise<void> {
		const websocketService = this.app.get<WebSocketService>(Identifiers.P2P.WebSocket.Service);

		// Constructing the processor installs its connection hook on the transport.
		this.app.get<PeerProcessor>(Identifiers.P2P.Peer.Processor);

		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const routes: Contracts.Kernel.Container.Newable<Interfaces.Route<any, any>>[] = [
			GetApiNodesRoute,
			GetBlocksRoute,
			GetMessagesRoute,
			GetPeersRoute,
			GetProposalRoute,
			GetStatusRoute,
			PostMessageRoute,
			PostProposalRoute,
		];

		for (const route of routes) {
			websocketService.registerRoute(this.app.resolve(route));
		}
	}

	public async dispose(): Promise<void> {
		await this.app.get<Contracts.P2PService.Service>(Identifiers.P2P.Service).dispose();
	}

	#transportConfiguration(): Contracts.Kernel.PluginConfiguration {
		return this.app.getTagged<Contracts.Kernel.PluginConfiguration>(
			Identifiers.ServiceProvider.Configuration,
			"plugin",
			"p2p-websocket",
		);
	}

	// Mirrors defaults.ts; the listening address is validated by @mainsail/p2p-websocket.
	public configSchema(): Joi.AnySchema {
		return Joi.object({
			blacklist: Joi.array().items(Joi.string()).required(),
			getBlocksTimeout: Joi.number().integer().min(0).required(),
			maxPeersBroadcast: Joi.number().integer().min(0).required(),
			minimumNetworkReach: Joi.number().integer().min(0).required(),
			peerBanTime: Joi.number().integer().min(0).required(),
			whitelist: Joi.array().items(Joi.string()).required(),
		}).unknown(true);
	}
}
