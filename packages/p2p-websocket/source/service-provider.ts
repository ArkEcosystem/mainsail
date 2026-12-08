import type { Contracts } from "@mainsail/contracts";
import type WebSocket from "ws";

import { Identifiers } from "@mainsail/constants";
import { injectable } from "@mainsail/container";
import { Providers } from "@mainsail/kernel";
import Joi from "joi";

import { AddressFamilyVerifier } from "./address-family-verifier.js";
import { BanList } from "./ban-list.js";
import { ConnectionLimitVerifier } from "./connection-limit-verifier.js";
import { ConnectionRepository } from "./connection-repository.js";
import { Connection } from "./connection.js";
import { Dialer } from "./dialer.js";
import { InboundBanList } from "./inbound-ban-list.js";
import { IpVerifier } from "./ip-verifier.js";
import { Listener } from "./listener.js";
import { Logger } from "./logger.js";
import { ReceiveCodecMiddleware, SendCodecMiddleware } from "./middleware/index.js";
import { Router } from "./router.js";
import { Sender } from "./sender.js";
import { Server } from "./server.js";
import { Service } from "./service.js";
import { SubnetLimitVerifier } from "./subnet-limit-verifier.js";

// Binds the transport. Register it before the package that owns the server lifecycle.
@injectable()
export class ServiceProvider extends Providers.ServiceProvider {
	public async register(): Promise<void> {
		this.app.bind(Identifiers.P2P.WebSocket.Logger).to(Logger).inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.BanList).to(BanList).inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.InboundBanList).to(InboundBanList).inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.Connection.Repository).to(ConnectionRepository).inSingletonScope();

		// Verifiers run in this order at accept time: the cheapest, most definitive check first. The ban lists
		// and the repository are bound under their own identifiers because others use them too.
		this.app.bind(Identifiers.P2P.WebSocket.Connection.Verifiers).to(AddressFamilyVerifier).inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.Connection.Verifiers).to(IpVerifier).inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.Connection.Verifiers).toService(Identifiers.P2P.WebSocket.BanList);
		this.app
			.bind(Identifiers.P2P.WebSocket.Connection.Verifiers)
			.toService(Identifiers.P2P.WebSocket.InboundBanList);
		this.app
			.bind(Identifiers.P2P.WebSocket.Connection.Verifiers)
			.toService(Identifiers.P2P.WebSocket.Connection.Repository);
		// After the duplicate check, so a second socket from a connected address is told so and not that its
		// subnet or we are full. The subnet comes first: it is about the address, and tells a dialer more.
		this.app.bind(Identifiers.P2P.WebSocket.Connection.Verifiers).to(SubnetLimitVerifier).inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.Connection.Verifiers).to(ConnectionLimitVerifier).inSingletonScope();

		this.app
			.bind<Contracts.P2PWebSocket.ConnectionFactory>(Identifiers.P2P.WebSocket.Connection.Factory)
			.toFactory(
				() => (ws: WebSocket, options: Contracts.P2PWebSocket.ConnectionOptions) =>
					this.app.resolve(Connection).init(ws, options),
			);
		// Middleware runs in binding order; other packages may add steps under the same identifier.
		this.app.bind(Identifiers.P2P.WebSocket.ReceiveMiddleware).to(ReceiveCodecMiddleware).inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.SendMiddleware).to(SendCodecMiddleware).inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.Router).to(Router).inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.Sender).to(Sender).inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.Listener).to(Listener).inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.Dialer).to(Dialer).inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.Server).to(Server).inSingletonScope();
		this.app.bind(Identifiers.P2P.WebSocket.Service).to(Service).inSingletonScope();
	}

	// Only prepares the server. Listening is started by the bootstrapper via Service.boot()
	// once the node state is ready to answer peers.
	public async boot(): Promise<void> {
		this.app.get<Service>(Identifiers.P2P.WebSocket.Service).initialize();
	}

	public configSchema(): Joi.AnySchema {
		return Joi.object({
			blacklist: Joi.array().items(Joi.string()).required(),
			logger: Joi.object({
				enabled: Joi.bool().required(),
			}).required(),
			minimumVersions: Joi.array().items(Joi.string()).required(),
			server: Joi.object({
				banTime: Joi.number().integer().min(0).required(),
				hostname: Joi.string()
					.ip({ version: ["ipv4", "ipv6"] })
					.required(),
				inboundBanTime: Joi.number().integer().min(0).required(),
				maxInboundConnections: Joi.number().integer().min(0).required(),
				maxOutboundConnections: Joi.number().integer().min(0).required(),
				maxSameSubnetConnections: Joi.number().integer().min(0).required(),
				port: Joi.number().integer().min(1).max(65_535).required(),
			}).required(),
			whitelist: Joi.array().items(Joi.string()).required(),
		}).unknown(true);
	}
}
