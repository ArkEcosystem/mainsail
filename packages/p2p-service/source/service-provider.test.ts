import type { Contracts } from "@mainsail/contracts";

import { Events, Identifiers } from "@mainsail/constants";
import { injectable, multiInject } from "@mainsail/container";
import { Application, Providers } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { defaults } from "./defaults.js";
import { Header } from "./header.js";
import {
	HeaderHandleReceiveMiddleware,
	HeaderIncludeReceiveMiddleware,
	HeaderIncludeSendMiddleware,
	ValidateReceiveMiddleware,
	ValidateSendMiddleware,
} from "./middleware/index.js";
import { ServiceProvider } from "./service-provider.js";

// The services of other packages the peer layer is built on. Nothing here calls into these: a stand-in
// is enough for the bindings to resolve. The ones that are called when a service is made follow below.
const SERVICES_OF_OTHER_PACKAGES = [
	Identifiers.Services.Log.Service,
	Identifiers.State.Store,
	Identifiers.Database.Service,
	Identifiers.BlockchainUtils.RoundCalculator,
	Identifiers.Cryptography.Configuration,
	Identifiers.Cryptography.Validator,
	Identifiers.Cryptography.Commit.Factory,
	Identifiers.Cryptography.Message.Factory,
	Identifiers.Cryptography.Proposal.Factory,
	Identifiers.Consensus.Processor.Commit,
	Identifiers.Consensus.Processor.Message,
	Identifiers.Consensus.Processor.Proposal,
];

// What the provider binds as a service of its own.
const SERVICES = [
	Identifiers.P2P.Logger,
	Identifiers.P2P.Peer.Repository,
	Identifiers.P2P.Peer.Communicator,
	Identifiers.P2P.Peer.Disposer,
	Identifiers.P2P.Peer.Discoverer,
	Identifiers.P2P.Peer.Processor,
	Identifiers.P2P.Peer.Verifier,
	Identifiers.P2P.Peer.Seeds,
	Identifiers.P2P.Peer.DialQueue,
	Identifiers.P2P.PendingCommits,
	Identifiers.P2P.Header.Service,
	Identifiers.P2P.Downloader.Block,
	Identifiers.P2P.Downloader.Proposal,
	Identifiers.P2P.Downloader.Message,
	Identifiers.P2P.Broadcaster,
	Identifiers.P2P.Service,
];

// Asks for the steps bound on each side of the transport, in the order of the bindings.
@injectable()
class Middleware {
	@multiInject(Identifiers.P2P.WebSocket.ReceiveMiddleware)
	public readonly receive!: object[];

	@multiInject(Identifiers.P2P.WebSocket.SendMiddleware)
	public readonly send!: object[];
}

describe<{
	app: Application;
	serviceProvider: ServiceProvider;
	websocketService: any;
	routes: Contracts.P2PWebSocket.Route<unknown, unknown>[];
	poolEvents: string[];
}>("ServiceProvider", ({ it, assert, beforeEach, spy }) => {
	beforeEach((context) => {
		context.routes = [];
		context.poolEvents = [];
		context.websocketService = {
			registerRoute: (route: Contracts.P2PWebSocket.Route<unknown, unknown>) => context.routes.push(route),
		};

		context.app = new Application();
		for (const identifier of SERVICES_OF_OTHER_PACKAGES) {
			context.app.bind(identifier).toConstantValue({});
		}
		context.app.bind(Identifiers.Services.EventDispatcher.Service).toConstantValue({
			dispatch: async () => {},
			forget: () => {},
			listen: () => {},
		});
		context.app.bind(Identifiers.TransactionPool.Worker).toConstantValue({
			registerEventHandler: (event: string) => context.poolEvents.push(event),
		});
		context.app.bind(Identifiers.Consensus.Service).toConstantValue({
			getBlockNumber: () => 7,
			getRound: () => 2,
			getStep: () => 0,
		});
		context.app.bind(Identifiers.Consensus.RoundStateRepository).toConstantValue({
			getRoundState: () => ({
				getProposal: () => {},
				getValidatorsSignedPrecommit: () => [],
				getValidatorsSignedPrevote: () => [],
			}),
		});
		context.app.bind(Identifiers.P2P.WebSocket.Service).toConstantValue(context.websocketService);
		context.app
			.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue(new Providers.PluginConfiguration().from("", defaults))
			.whenTagged("plugin", "p2p-service");
		// The port arrives as text when it comes from the environment.
		context.app
			.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue({ getRequired: () => "4002" })
			.whenTagged("plugin", "p2p-websocket");

		context.serviceProvider = context.app.resolve(ServiceProvider);
	});

	it("#register - should bind the services, the factories and the exemption of the seeds", async ({
		app,
		serviceProvider,
	}) => {
		await serviceProvider.register();

		for (const identifier of [
			...SERVICES,
			Identifiers.P2P.Peer.Factory,
			Identifiers.P2P.Header.Factory,
			Identifiers.P2P.WebSocket.Connection.SubnetLimitExemption,
			Identifiers.P2P.WebSocket.ReceiveMiddleware,
			Identifiers.P2P.WebSocket.SendMiddleware,
		]) {
			assert.true(app.isBound(identifier));
		}
	});

	it("#register - should bind services that resolve, each of them once", async ({ app, serviceProvider }) => {
		await serviceProvider.register();

		for (const identifier of SERVICES) {
			const service = app.get<object>(identifier);

			assert.object(service);
			assert.is(app.get(identifier), service);
		}
	});

	it("#register - should bind the middleware so that the validation sees a request first and a response last", async ({
		app,
		serviceProvider,
	}) => {
		await serviceProvider.register();

		const { receive, send } = app.resolve(Middleware);

		assert.equal(
			receive.map((step) => step.constructor),
			[ValidateReceiveMiddleware, HeaderHandleReceiveMiddleware, HeaderIncludeReceiveMiddleware],
		);
		// The send steps unwind in reverse on the response: the validation reads it before the others.
		assert.equal(
			send.map((step) => step.constructor),
			[HeaderIncludeSendMiddleware, ValidateSendMiddleware],
		);
	});

	it("#register - should bind a factory that makes a peer for an address, on the port we listen on ourselves", async ({
		app,
		serviceProvider,
	}) => {
		await serviceProvider.register();
		const peerFactory = app.get<Contracts.P2PService.PeerFactory>(Identifiers.P2P.Peer.Factory);

		const peer = peerFactory("::ffff:178.165.55.1");

		assert.equal(peer.ip, "178.165.55.1");
		assert.is(peer.port, 4002);
		assert.is.not(peerFactory("178.165.55.1"), peer);
	});

	it("#register - should bind a peer factory that hands back a peer that was forgotten, with its dials counted anew", async ({
		app,
		serviceProvider,
	}) => {
		await serviceProvider.register();
		const peerFactory = app.get<Contracts.P2PService.PeerFactory>(Identifiers.P2P.Peer.Factory);
		const repository = app.get<Contracts.P2PService.PeerRepository>(Identifiers.P2P.Peer.Repository);

		const peer = peerFactory("178.165.55.1");
		peer.dialAttempts = 5;
		peer.recordFailedDownload();
		repository.setKnownPeer(peer);
		repository.forgetKnownPeer(peer);

		// What the peer did is not cleared by our forgetting it, however the address is written.
		const restored = peerFactory("::ffff:178.165.55.1");
		assert.is(restored, peer);
		assert.is(restored.dialAttempts, 0);
		assert.true(restored.hasFailedDownloadRecently());

		assert.is.not(peerFactory("178.165.55.2"), peer);
	});

	it("#register - should bind a peer factory that refuses what is not an address", async ({
		app,
		serviceProvider,
	}) => {
		await serviceProvider.register();
		const peerFactory = app.get<Contracts.P2PService.PeerFactory>(Identifiers.P2P.Peer.Factory);

		assert.throws(() => peerFactory("not-an-address"));
	});

	it("#register - should bind a factory that makes a header of the moment it is called", async ({
		app,
		serviceProvider,
	}) => {
		await serviceProvider.register();
		const headerFactory = app.get<Contracts.P2PService.HeaderFactory>(Identifiers.P2P.Header.Factory);

		const header = headerFactory();

		assert.instance(header, Header);
		assert.equal(header.blockNumber, 7);
		assert.equal(header.round, 2);
		assert.is.not(headerFactory(), header);
	});

	it("#register - should exempt the seeds from the limit of connections per subnet", async ({
		app,
		serviceProvider,
	}) => {
		await serviceProvider.register();
		app.rebind(Identifiers.P2P.Peer.Seeds).toConstantValue({ isSeed: (ip: string) => ip === "178.165.55.1" });

		const exemption = app.get<Contracts.P2PWebSocket.SubnetLimitExemption>(
			Identifiers.P2P.WebSocket.Connection.SubnetLimitExemption,
		);

		assert.true(exemption.isExempt("178.165.55.1"));
		assert.false(exemption.isExempt("178.165.55.2"));
	});

	it("#boot - should register the routes with the transport and have the connections handed to the peer layer", async ({
		serviceProvider,
		websocketService,
		routes,
		poolEvents,
	}) => {
		await serviceProvider.register();

		await serviceProvider.boot();

		assert.equal(
			routes.map((route) => route.path),
			[
				"getApiNodes",
				"getBlocks",
				"getMessages",
				"getPeers",
				"getProposal",
				"getStatus",
				"postMessage",
				"postProposal",
			],
		);
		for (const route of routes) {
			assert.function(route.handle);
			assert.object(route.codec);
			assert.object(route.schema);
		}
		// The peer processor is made here: it takes the connections of the transport and the reports of
		// the transaction pool.
		assert.function(websocketService.onConnection);
		assert.equal(poolEvents, [Events.PeerEvent.Removed]);
	});

	it("#dispose - should stop the service", async ({ app, serviceProvider }) => {
		const service = { dispose: async () => {} };
		const dispose = spy(service, "dispose");
		app.bind(Identifiers.P2P.Service).toConstantValue(service);

		await serviceProvider.dispose();

		dispose.calledOnce();
	});

	it("#configSchema - should accept the defaults", ({ serviceProvider }) => {
		assert.undefined(serviceProvider.configSchema().validate(defaults).error);
	});

	it("#configSchema - should accept settings of other packages next to its own", ({ serviceProvider }) => {
		assert.undefined(serviceProvider.configSchema().validate({ ...defaults, another: true }).error);
	});

	it("#configSchema - should reject a setting that is missing or out of range", ({ serviceProvider }) => {
		const schema = serviceProvider.configSchema();

		for (const key of ["maxPeersBroadcast", "minimumNetworkReach", "peerBanTime"]) {
			assert.defined(schema.validate({ ...defaults, [key]: undefined }).error);
			assert.defined(schema.validate({ ...defaults, [key]: -1 }).error);
			assert.defined(schema.validate({ ...defaults, [key]: 1.5 }).error);
		}
	});
});
