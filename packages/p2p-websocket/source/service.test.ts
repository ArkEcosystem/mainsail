import { Enums, Events, Identifiers } from "@mainsail/constants";
import { Application, Providers } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { constants } from "./constants.js";
import { defaults } from "./defaults.js";
import { Service } from "./service.js";

describe<{
	service: Service;
	server: any;
	repository: any;
	router: any;
	listener: any;
	dialer: any;
	banList: any;
	inboundBanList: any;
	milestone: any;
	version: { value: string };
	listeners: Map<string, any>;
}>("Service", ({ it, assert, beforeEach, spy }) => {
	const makeConnection = (remoteVersion: string | undefined) => {
		const closed: Enums.P2P.CloseReason[] = [];

		return { close: async (reason: Enums.P2P.CloseReason) => void closed.push(reason), closed, remoteVersion };
	};

	beforeEach((context) => {
		context.listeners = new Map();
		context.server = { boot: async () => {}, dispose: async () => {}, initialize: () => {} };
		context.repository = { all: () => [], get: () => undefined };
		context.router = { register: () => {} };
		context.listener = {};
		context.dialer = { dial: async () => {} };
		context.banList = { all: () => [], ban: () => {}, isBanned: () => false };
		context.inboundBanList = { ban: () => {} };
		context.milestone = {};
		context.version = { value: "1.2.3" };

		const app = new Application();
		app.bind(Identifiers.Application.Version).toDynamicValue(() => context.version.value);
		app.bind(Identifiers.Services.EventDispatcher.Service).toConstantValue({
			forget: (name: string) => context.listeners.delete(name),
			listen: (name: string, listener: any) => context.listeners.set(name, listener),
		});
		app.bind(Identifiers.P2P.WebSocket.Server).toConstantValue(context.server);
		app.bind(Identifiers.P2P.WebSocket.Router).toConstantValue(context.router);
		app.bind(Identifiers.P2P.WebSocket.Listener).toConstantValue(context.listener);
		app.bind(Identifiers.P2P.WebSocket.Dialer).toConstantValue(context.dialer);
		app.bind(Identifiers.P2P.WebSocket.BanList).toConstantValue(context.banList);
		app.bind(Identifiers.P2P.WebSocket.InboundBanList).toConstantValue(context.inboundBanList);
		app.bind(Identifiers.P2P.WebSocket.Connection.Repository).toConstantValue(context.repository);
		app.bind(Identifiers.Cryptography.Configuration).toConstantValue({
			getMilestone: () => context.milestone,
			getNetwork: () => ({ name: "devnet" }),
		});
		app.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue(new Providers.PluginConfiguration().from("", defaults))
			.whenTagged("plugin", "p2p-websocket");

		context.service = app.resolve(Service);
	});

	it("#initialize - should refuse to start with a version that does not fit into a hello", ({
		service,
		server,
		version,
		listeners,
	}) => {
		const initialize = spy(server, "initialize");
		// As many bytes as a hello has room for fit, one more does not; a character may be more than one byte.
		version.value = `1.0.0-${"a".repeat(constants.MAX_VERSION_LENGTH - 6)}`;
		service.initialize();
		initialize.calledOnce();

		version.value = `1.0.0-${"a".repeat(constants.MAX_VERSION_LENGTH - 5)}`;
		assert.throws(() => service.initialize(), "is longer than the 255 bytes of a hello");

		version.value = `1.0.0-${"a".repeat(constants.MAX_VERSION_LENGTH - 7)}é`;
		assert.throws(() => service.initialize(), "is longer than the 255 bytes of a hello");
		initialize.calledOnce();
		assert.equal(listeners.size, 1);
	});

	it("#initialize - should prepare the server and watch for a new milestone", ({ service, server, listeners }) => {
		const initialize = spy(server, "initialize");

		service.initialize();

		initialize.calledOnce();
		assert.true(listeners.has(Events.CryptoEvent.MilestoneChanged));
	});

	it("#boot - should start the server", async ({ service, server }) => {
		const boot = spy(server, "boot");

		await service.boot();

		boot.calledOnce();
	});

	it("should close the connections of peers whose software a new milestone no longer accepts", async ({
		service,
		repository,
		milestone,
		listeners,
	}) => {
		const current = makeConnection("2.6.1");
		const outdated = makeConnection("2.5.9");
		const handshaking = makeConnection(undefined);
		repository.all = () => [current, outdated, handshaking];

		service.initialize();
		milestone.p2p = { minimumVersions: ["^2.6.0"] };
		await listeners.get(Events.CryptoEvent.MilestoneChanged).handle({ name: Events.CryptoEvent.MilestoneChanged });

		assert.equal(outdated.closed, [Enums.P2P.CloseReason.VersionMismatch]);
		assert.equal(current.closed, []);
		// Its handshake checks the version once the hello is in.
		assert.equal(handshaking.closed, []);
	});

	it("#dispose - should stop watching for milestones and stop the server", async ({ service, server, listeners }) => {
		const dispose = spy(server, "dispose");
		service.initialize();

		await service.dispose();

		assert.false(listeners.has(Events.CryptoEvent.MilestoneChanged));
		dispose.calledOnce();
	});

	it("#registerRoute - should hand the route to the router", ({ service, router }) => {
		const register = spy(router, "register");
		const route = { path: "echo" } as any;

		service.registerRoute(route);

		register.calledOnce();
		register.calledWith(route);
	});

	it("#onConnection - should hear of the connections of both directions through one handler", ({
		service,
		listener,
		dialer,
	}) => {
		const handler = () => {};

		service.onConnection = handler;

		assert.is(listener.onConnection, handler);
		assert.is(dialer.onConnection, handler);

		service.onConnection = undefined;

		assert.undefined(listener.onConnection);
		assert.undefined(dialer.onConnection);
	});

	it("#dial - should dial through the dialer and fail as it does", async ({ service, dialer }) => {
		const dial = spy(dialer, "dial");

		await service.dial("ws://178.165.55.55:4002");

		dial.calledOnce();
		dial.calledWith("ws://178.165.55.55:4002");

		dialer.dial = async () => {
			throw new Error("refused");
		};
		await assert.rejects(() => service.dial("ws://178.165.55.55:4002"), "refused");
	});

	it("#disconnect - should close the connection to an address gracefully, if there is one", async ({
		service,
		repository,
	}) => {
		const connection = makeConnection("2.6.1");
		repository.get = (ip: string) => (ip === "178.165.55.55" ? connection : undefined);

		await service.disconnect("178.165.55.55");
		await service.disconnect("178.165.55.56");

		assert.equal(connection.closed, [Enums.P2P.CloseReason.LocalClose]);
	});

	it("#terminate - should drop the connection to an address at once, if there is one", ({ service, repository }) => {
		const terminated: Enums.P2P.CloseReason[] = [];
		const connection = { terminate: (reason: Enums.P2P.CloseReason) => terminated.push(reason) };
		repository.get = (ip: string) => (ip === "178.165.55.55" ? connection : undefined);

		service.terminate("178.165.55.55");
		service.terminate("178.165.55.55", Enums.P2P.CloseReason.ProtocolError);
		service.terminate("178.165.55.56");

		assert.equal(terminated, [Enums.P2P.CloseReason.LocalClose, Enums.P2P.CloseReason.ProtocolError]);
	});

	it("#ban - should put the address on the ban list and drop its connection", ({ service, repository, banList }) => {
		const terminated: Enums.P2P.CloseReason[] = [];
		const connection = { terminate: (reason: Enums.P2P.CloseReason) => terminated.push(reason) };
		repository.get = (ip: string) => (ip === "178.165.55.55" ? connection : undefined);
		const ban = spy(banList, "ban");

		service.ban("178.165.55.55", 1000);
		// An address we are not connected with is banned just the same.
		service.ban("178.165.55.56", 2000);

		ban.calledTimes(2);
		ban.calledWith("178.165.55.55", 1000);
		ban.calledWith("178.165.55.56", 2000);
		assert.equal(terminated, [Enums.P2P.CloseReason.Banned]);
	});

	it("#isBanned and #bans - should answer from the ban list", ({ service, banList }) => {
		banList.isBanned = (ip: string) => ip === "178.165.55.55";
		banList.all = () => [{ ip: "178.165.55.55", until: 1000 }];

		assert.true(service.isBanned("178.165.55.55"));
		assert.false(service.isBanned("178.165.55.56"));
		assert.equal(service.bans(), [{ ip: "178.165.55.55", until: 1000 }]);
	});

	it("#banInbound - should put the address on the inbound ban list only", ({ service, banList, inboundBanList }) => {
		const ban = spy(banList, "ban");
		const banInbound = spy(inboundBanList, "ban");

		service.banInbound("178.165.55.55");

		banInbound.calledOnce();
		banInbound.calledWith("178.165.55.55");
		ban.neverCalled();
	});
});
