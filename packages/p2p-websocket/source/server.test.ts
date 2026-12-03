import { Enums, Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";
import { once } from "node:events";
import { createServer, get, type IncomingMessage, type Server as HttpServer } from "node:http";
import { type AddressInfo, connect } from "node:net";

import { constants } from "./constants.js";
import { Server } from "./server.js";

describe<{
	app: Application;
	server: Server;
	listener: any;
	repository: any;
	settings: { hostname: string; maxInboundConnections: number; port: number };
	logged: string[];
	calls: string[];
	// The HTTP server the server under test created and handed to the listener.
	http: () => HttpServer;
}>("Server", ({ it, assert, beforeEach, afterEach, stub, nock }) => {
	beforeEach((context) => {
		let http!: HttpServer;
		context.http = () => http;
		context.calls = [];
		context.logged = [];
		// Port 0 lets the system pick a free one.
		context.settings = { hostname: "127.0.0.1", maxInboundConnections: 50, port: 0 };
		context.listener = {
			initialize: (server: HttpServer) => (http = server),
			start: () => context.calls.push("listener.start"),
			stop: async () => void context.calls.push("listener.stop"),
		};
		context.repository = { all: () => [] };

		context.app = new Application();
		context.app.bind(Identifiers.Services.Log.Service).toConstantValue({
			info: (message: string) => context.logged.push(message),
		});
		context.app
			.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue({
				getRequired: (key: string) => (context.settings as Record<string, unknown>)[key.replace("server.", "")],
			})
			.whenTagged("plugin", "p2p-websocket");
		context.app.bind(Identifiers.P2P.WebSocket.Listener).toConstantValue(context.listener);
		context.app.bind(Identifiers.P2P.WebSocket.Connection.Repository).toConstantValue(context.repository);

		context.server = context.app.resolve(Server);

		nock.enableNetConnect("127.0.0.1");
	});

	afterEach(({ http }) => {
		nock.disableNetConnect();
		http()?.close();
	});

	it("#initialize - should hand the listener the server it accepts upgrades on", ({ server, http }) => {
		server.initialize();

		assert.defined(http());
		assert.false(http().listening);
	});

	it("#boot - should start the listener and then listen on the configured address", async ({
		server,
		http,
		calls,
		logged,
	}) => {
		server.initialize();

		await server.boot();

		assert.equal(calls, ["listener.start"]);
		assert.true(http().listening);
		assert.equal((http().address() as AddressInfo).address, "127.0.0.1");
		assert.equal(logged, ["P2P Server started at 127.0.0.1:0"]);
	});

	it("should answer a plain HTTP request with 426: only the WebSocket upgrade is served", async ({
		server,
		http,
	}) => {
		server.initialize();
		await server.boot();
		const { port } = http().address() as AddressInfo;

		const [response]: [IncomingMessage] = (await once(get(`http://127.0.0.1:${port}/`), "response")) as any;
		response.resume();

		assert.equal(response.statusCode, 426);
		assert.equal(response.headers.upgrade, "websocket");
		assert.equal(response.headers.connection, "close");
	});

	it("should drop a socket that has not asked for the upgrade within the connect timeout", async ({
		server,
		http,
	}) => {
		const { CONNECT_CHECK_INTERVAL, CONNECT_TIMEOUT } = constants;
		constants.CONNECT_CHECK_INTERVAL = 10;
		constants.CONNECT_TIMEOUT = 50;

		try {
			server.initialize();
			await server.boot();
			const { port } = http().address() as AddressInfo;

			// One says nothing, the other stops in the middle of its upgrade request.
			const silent = connect(port, "127.0.0.1").resume();
			const unfinished = connect(port, "127.0.0.1").resume();
			unfinished.write("GET / HTTP/1.1\r\nUpgrade: websocket\r\n");

			await Promise.all([once(silent, "close"), once(unfinished, "close")]);
		} finally {
			constants.CONNECT_CHECK_INTERVAL = CONNECT_CHECK_INTERVAL;
			constants.CONNECT_TIMEOUT = CONNECT_TIMEOUT;
		}
	});

	it("should hold no more sockets for an address than it may have, and take one again when one has gone", async ({
		server,
		http,
	}) => {
		server.initialize();
		await server.boot();
		const { port } = http().address() as AddressInfo;
		const held = async (): Promise<number> =>
			new Promise((resolve) => http().getConnections((_, count) => resolve(count)));

		const sockets = [];
		try {
			for (let index = 0; index < constants.MAX_SOCKETS_PER_ADDRESS; index++) {
				sockets.push(connect(port, "127.0.0.1").resume());
			}
			await Promise.all(sockets.map(async (socket) => once(socket, "connect")));

			// One more is dropped; the ones that were there stay.
			const dropped = connect(port, "127.0.0.1").resume();
			sockets.push(dropped);
			await once(dropped, "close");
			assert.equal(await held(), constants.MAX_SOCKETS_PER_ADDRESS);

			sockets[0].destroy();
			while ((await held()) === constants.MAX_SOCKETS_PER_ADDRESS) {
				await new Promise((resolve) => setTimeout(resolve, 5));
			}

			// The address has a socket to spare again: this one is served.
			const served = connect(port, "127.0.0.1");
			sockets.push(served);
			served.write("GET / HTTP/1.1\r\nHost: node\r\n\r\n");
			const [answer] = await once(served, "data");
			assert.true(answer.toString().startsWith("HTTP/1.1 426"));
		} finally {
			for (const socket of sockets) {
				socket.destroy();
			}
		}
	});

	it("should hold no more sockets than the inbound connections it may have and the pending ones on top", async ({
		server,
		settings,
		http,
	}) => {
		const { MAX_PENDING_SOCKETS } = constants;
		constants.MAX_PENDING_SOCKETS = 1;
		settings.maxInboundConnections = 2;

		const sockets = [];
		try {
			server.initialize();
			await server.boot();
			const { port } = http().address() as AddressInfo;

			for (let index = 0; index < 3; index++) {
				sockets.push(connect(port, "127.0.0.1").resume());
			}
			await Promise.all(sockets.map(async (socket) => once(socket, "connect")));

			// One more is dropped as it arrives; the ones that were there stay.
			const dropped = connect(port, "127.0.0.1").resume();
			sockets.push(dropped);
			await once(dropped, "close");

			assert.equal(http().maxConnections, 3);
			assert.equal(await new Promise((resolve) => http().getConnections((_, count) => resolve(count))), 3);
		} finally {
			constants.MAX_PENDING_SOCKETS = MAX_PENDING_SOCKETS;
			for (const socket of sockets) {
				socket.destroy();
			}
		}
	});

	it("#boot - should stop the listener and terminate the application when the port cannot be taken", async ({
		app,
		server,
		settings,
		calls,
		logged,
	}) => {
		const terminated: any[][] = [];
		stub(app, "terminate").callsFake(async (...parameters) => void terminated.push(parameters));

		const occupier = createServer();
		occupier.listen(0, "127.0.0.1");
		await once(occupier, "listening");
		settings.port = (occupier.address() as AddressInfo).port;

		try {
			server.initialize();
			await server.boot();
		} finally {
			occupier.close();
		}

		assert.equal(calls, ["listener.start", "listener.stop"]);
		assert.equal(terminated.length, 1);
		assert.equal(terminated[0][0], "Failed to start P2P Server!");
		assert.equal(terminated[0][1].code, "EADDRINUSE");
		assert.equal(logged, []);
	});

	it("#dispose - should stop the listener, close the connections that are left and release the port", async ({
		server,
		repository,
		http,
		calls,
		logged,
	}) => {
		const closedWith: Enums.P2P.CloseReason[] = [];
		repository.all = () => [
			{ close: async (reason: Enums.P2P.CloseReason) => void closedWith.push(reason) },
			{ close: async (reason: Enums.P2P.CloseReason) => void closedWith.push(reason) },
		];
		server.initialize();
		await server.boot();

		await server.dispose();

		assert.equal(calls, ["listener.start", "listener.stop"]);
		assert.equal(closedWith, [Enums.P2P.CloseReason.Shutdown, Enums.P2P.CloseReason.Shutdown]);
		assert.false(http().listening);
		assert.equal(logged, ["P2P Server started at 127.0.0.1:0", "P2P Server stopped at 127.0.0.1:0"]);
	});

	it("#dispose - should not wait for sockets that never completed a request", async ({ server, http }) => {
		server.initialize();
		await server.boot();
		const { port } = http().address() as AddressInfo;

		// One says nothing, the other stops in the middle of its request.
		const accepted = [once(http(), "connection")];
		const silent = connect(port, "127.0.0.1").resume();
		await Promise.all([once(silent, "connect"), ...accepted]);
		const unfinished = connect(port, "127.0.0.1").resume();
		await once(unfinished, "connect");
		unfinished.write("GET / HTTP/1.1\r\nHost: ");
		await new Promise((resolve) => setTimeout(resolve, 50));

		const closed = Promise.all([once(silent, "close"), once(unfinished, "close")]);
		await server.dispose();
		await closed;

		assert.false(http().listening);
	});

	it("#dispose - should have no port to release for a server that never listened", async ({
		server,
		calls,
		logged,
	}) => {
		server.initialize();

		await server.dispose();

		assert.equal(calls, ["listener.stop"]);
		assert.equal(logged, ["P2P Server stopped at 127.0.0.1:0"]);
	});

	it("#dispose - should fail the application when stopping fails", async ({ app, server, listener }) => {
		const failed: any[][] = [];
		stub(app, "fail").callsFake((...parameters) => void failed.push(parameters));
		listener.stop = async () => {
			throw new Error("stuck");
		};
		server.initialize();

		await server.dispose();

		assert.equal(failed.length, 1);
		assert.equal(failed[0][0], "Failed to stop P2P Server!");
		assert.equal(failed[0][1].message, "stuck");
	});
});
