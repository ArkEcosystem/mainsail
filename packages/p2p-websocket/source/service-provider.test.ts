import { Enums, Identifiers } from "@mainsail/constants";
import { injectable, multiInject } from "@mainsail/container";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";
import { EventEmitter } from "node:events";
import type { Contracts } from "@mainsail/contracts";

import { AddressFamilyVerifier } from "./address-family-verifier.js";
import { BanList } from "./ban-list.js";
import { ConnectionLimitVerifier } from "./connection-limit-verifier.js";
import { ConnectionRepository } from "./connection-repository.js";
import { Connection } from "./connection.js";
import { defaults } from "./defaults.js";
import { InboundBanList } from "./inbound-ban-list.js";
import { IpVerifier } from "./ip-verifier.js";
import { ReceiveCodecMiddleware, SendCodecMiddleware } from "./middleware/index.js";
import { ServiceProvider } from "./service-provider.js";
import { SubnetLimitVerifier } from "./subnet-limit-verifier.js";

// Asks for everything bound under the identifiers others add to, in the order of the bindings.
@injectable()
class Bindings {
	@multiInject(Identifiers.P2P.WebSocket.Connection.Verifiers)
	public readonly verifiers!: object[];

	@multiInject(Identifiers.P2P.WebSocket.ReceiveMiddleware)
	public readonly receiveMiddleware!: object[];

	@multiInject(Identifiers.P2P.WebSocket.SendMiddleware)
	public readonly sendMiddleware!: object[];
}

describe<{
	app: Application;
	serviceProvider: ServiceProvider;
}>("ServiceProvider", ({ it, assert, beforeEach, spy }) => {
	beforeEach((context) => {
		context.app = new Application();
		// What the bound classes need from outside the package.
		context.app.bind(Identifiers.Services.Log.Service).toConstantValue({});
		context.app
			.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue({})
			.whenTagged("plugin", "p2p-websocket");

		context.serviceProvider = context.app.resolve(ServiceProvider);
	});

	it("#register - should bind the parts of the transport", async ({ app, serviceProvider }) => {
		await serviceProvider.register();

		for (const identifier of [
			Identifiers.P2P.WebSocket.Logger,
			Identifiers.P2P.WebSocket.BanList,
			Identifiers.P2P.WebSocket.InboundBanList,
			Identifiers.P2P.WebSocket.Connection.Repository,
			Identifiers.P2P.WebSocket.Connection.Factory,
			Identifiers.P2P.WebSocket.Router,
			Identifiers.P2P.WebSocket.Sender,
			Identifiers.P2P.WebSocket.Listener,
			Identifiers.P2P.WebSocket.Dialer,
			Identifiers.P2P.WebSocket.Server,
			Identifiers.P2P.WebSocket.Service,
		]) {
			assert.true(app.isBound(identifier));
		}
	});

	it("#register - should bind the verifiers in the order they are asked", async ({ app, serviceProvider }) => {
		await serviceProvider.register();

		const { verifiers } = app.resolve(Bindings);

		assert.equal(
			verifiers.map((verifier) => verifier.constructor),
			[
				AddressFamilyVerifier,
				IpVerifier,
				BanList,
				InboundBanList,
				ConnectionRepository,
				SubnetLimitVerifier,
				ConnectionLimitVerifier,
			],
		);
		// The ban lists and the repository asked here are the ones everybody else uses.
		assert.is(verifiers[2], app.get(Identifiers.P2P.WebSocket.BanList));
		assert.is(verifiers[3], app.get(Identifiers.P2P.WebSocket.InboundBanList));
		assert.is(verifiers[4], app.get(Identifiers.P2P.WebSocket.Connection.Repository));
	});

	it("#register - should bind the codec as the middleware of both directions", async ({ app, serviceProvider }) => {
		await serviceProvider.register();

		const { receiveMiddleware, sendMiddleware } = app.resolve(Bindings);

		assert.equal(
			receiveMiddleware.map((step) => step.constructor),
			[ReceiveCodecMiddleware],
		);
		assert.equal(
			sendMiddleware.map((step) => step.constructor),
			[SendCodecMiddleware],
		);
	});

	it("#register - should bind a factory that sets a connection up around a socket", async ({
		app,
		serviceProvider,
	}) => {
		app.bind(Identifiers.Application.Version).toConstantValue("1.2.3");
		await serviceProvider.register();

		const createConnection = app.get<Contracts.P2PWebSocket.ConnectionFactory>(
			Identifiers.P2P.WebSocket.Connection.Factory,
		);
		const first = createConnection(new EventEmitter() as any, {
			direction: Enums.P2P.Direction.Inbound,
			remoteAddress: "178.165.55.1",
		});
		const second = createConnection(new EventEmitter() as any, {
			direction: Enums.P2P.Direction.Outbound,
			remoteAddress: "178.165.55.2",
		});

		assert.instance(first, Connection);
		assert.equal(first.direction, Enums.P2P.Direction.Inbound);
		assert.equal(first.remoteAddress, "178.165.55.1");
		// One connection per socket.
		assert.is.not(second, first);
		assert.equal(second.remoteAddress, "178.165.55.2");
	});

	it("#boot - should prepare the service without starting it", async ({ app, serviceProvider }) => {
		const service = { boot: () => {}, initialize: () => {} };
		const initialize = spy(service, "initialize");
		const boot = spy(service, "boot");
		app.bind(Identifiers.P2P.WebSocket.Service).toConstantValue(service);

		await serviceProvider.boot();

		initialize.calledOnce();
		boot.neverCalled();
	});

	it("#configSchema - should accept the defaults", ({ serviceProvider }) => {
		assert.undefined(serviceProvider.configSchema().validate(defaults).error);
	});

	it("#configSchema - should accept settings of other packages next to its own", ({ serviceProvider }) => {
		assert.undefined(serviceProvider.configSchema().validate({ ...defaults, another: true }).error);
	});

	it("#configSchema - should reject values outside their range", ({ serviceProvider }) => {
		const schema = serviceProvider.configSchema();
		const withServer = (server: object) => ({ ...defaults, server: { ...defaults.server, ...server } });

		assert.defined(schema.validate({ ...defaults, blacklist: "178.165.*" }).error);
		assert.defined(schema.validate({ ...defaults, whitelist: [1] }).error);
		assert.defined(schema.validate({ ...defaults, minimumVersions: undefined }).error);
		assert.defined(schema.validate({ ...defaults, logger: {} }).error);
		assert.defined(schema.validate(withServer({ hostname: "localhost" })).error);
		assert.defined(schema.validate(withServer({ port: 0 })).error);
		assert.defined(schema.validate(withServer({ port: 65_536 })).error);
		assert.defined(schema.validate(withServer({ banTime: -1 })).error);
		assert.defined(schema.validate(withServer({ maxInboundConnections: -1 })).error);
		assert.defined(schema.validate(withServer({ maxOutboundConnections: 1.5 })).error);
		assert.defined(schema.validate(withServer({ maxSameSubnetConnections: -1 })).error);
		assert.defined(schema.validate(withServer({ inboundBanTime: -1 })).error);
	});
});
