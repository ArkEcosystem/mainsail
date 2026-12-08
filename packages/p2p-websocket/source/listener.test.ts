import type WebSocket from "ws";

import { Enums, Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";
import { randomBytes } from "node:crypto";
import { createServer, type Server as HttpServer } from "node:http";
import { Duplex } from "node:stream";
import type { Contracts } from "@mainsail/contracts";

import { ConnectionRepository } from "./connection-repository.js";
import { constants } from "./constants.js";
import { Listener } from "./listener.js";

// What the listener does with a connection it created.
type FakeConnection = Contracts.P2PWebSocket.ConnectionOptions & {
	ws: WebSocket;
	onRequest?: (path: string, payload: Buffer) => Promise<unknown>;
	opened: number;
	rejected: Enums.P2P.CloseReason[];
	closedWith: Enums.P2P.CloseReason[];
	open: () => Promise<void>;
	reject: (reason: Enums.P2P.CloseReason) => void;
	close: (reason: Enums.P2P.CloseReason) => Promise<void>;
	onClose: (listener: () => void) => void;
	// The socket is gone: runs the close listeners.
	drop: () => void;
};

// The server never listens: a test hands it the upgrade request a socket would have sent, over a
// stream that stands in for the socket and swallows what the listener writes to it.
const upgrade = (server: HttpServer, remoteAddress?: string): Duplex => {
	const socket = Object.assign(new Duplex({ read: () => {}, write: (chunk, encoding, callback) => callback() }), {
		remoteAddress,
	});

	server.emit(
		"upgrade",
		{
			headers: {
				connection: "Upgrade",
				"sec-websocket-key": randomBytes(16).toString("base64"),
				"sec-websocket-version": "13",
				upgrade: "websocket",
			},
			method: "GET",
			socket,
			url: "/",
		},
		socket,
		Buffer.alloc(0),
	);

	return socket;
};

// Lets everything that is queued behind the awaits of the listener run.
const settle = async (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe<{
	listener: Listener;
	server: HttpServer;
	repository: ConnectionRepository;
	connections: FakeConnection[];
	verified: string[];
	rejections: Map<string, Enums.P2P.CloseReason>;
	inboundBans: { ip: string; until: number }[];
	logged: string[];
	routed: any[][];
	// What the handshake of the next connections ends in; pending while unset.
	handshake: { result?: "open" | "failed" };
}>("Listener", ({ it, assert, beforeEach, afterEach, clock }) => {
	beforeEach((context) => {
		context.connections = [];
		context.verified = [];
		context.rejections = new Map();
		context.inboundBans = [];
		context.logged = [];
		context.routed = [];
		context.handshake = { result: "open" };
		context.repository = new ConnectionRepository();
		context.server = createServer();

		const createConnection = (ws: WebSocket, options: Contracts.P2PWebSocket.ConnectionOptions): FakeConnection => {
			const closeListeners: (() => void)[] = [];
			const connection: FakeConnection = {
				...options,
				close: async (reason) => {
					connection.closedWith.push(reason);
					connection.drop();
				},
				closedWith: [],
				drop: () => {
					for (const listener of closeListeners.splice(0)) {
						listener();
					}
				},
				onClose: (listener) => closeListeners.push(listener),
				open: async () => {
					connection.opened++;

					if (context.handshake.result === undefined) {
						await new Promise(() => {});
					}

					if (context.handshake.result === "failed") {
						throw new Error("handshake failed");
					}
				},
				opened: 0,
				reject: (reason) => connection.rejected.push(reason),
				rejected: [],
				ws,
			};
			context.connections.push(connection);

			return connection;
		};

		const verifier = (name: string) => ({
			verify: (ip: string, direction: Enums.P2P.Direction) => {
				context.verified.push(`${name}: ${ip} ${direction}`);
				return context.rejections.get(name);
			},
		});

		const app = new Application();
		app.bind(Identifiers.P2P.WebSocket.Logger).toConstantValue({
			debug: (message: string) => context.logged.push(`debug: ${message}`),
			error: (message: string) => context.logged.push(`error: ${message}`),
		});
		app.bind(Identifiers.P2P.WebSocket.Connection.Factory).toConstantValue(createConnection);
		app.bind(Identifiers.P2P.WebSocket.Connection.Repository).toConstantValue(context.repository);
		app.bind(Identifiers.P2P.WebSocket.BanList).toConstantValue({
			banInbound: (ip: string, until: number) => context.inboundBans.push({ ip, until }),
		});
		app.bind(Identifiers.P2P.WebSocket.Connection.Verifiers).toConstantValue(verifier("first"));
		app.bind(Identifiers.P2P.WebSocket.Connection.Verifiers).toConstantValue(verifier("second"));
		app.bind(Identifiers.P2P.WebSocket.Router).toConstantValue({
			handle: async (...parameters: any[]) => {
				context.routed.push(parameters);
				return { payload: Buffer.alloc(0), statusCode: 200 };
			},
		});

		context.listener = app.resolve(Listener);
		context.listener.initialize(context.server);
	});

	afterEach(async ({ listener }) => {
		await listener.stop();
	});

	it("#start - should listen, and refuse to start twice", ({ listener }) => {
		assert.equal(listener.state, Enums.P2P.ListenerState.Stopped);

		listener.start();

		assert.equal(listener.state, Enums.P2P.ListenerState.Listening);
		assert.throws(() => listener.start(), "Listener cannot start while listening");
	});

	it("should turn an accepted socket into an inbound connection and report it once its handshake is done", async ({
		listener,
		server,
		repository,
		connections,
		verified,
		logged,
	}) => {
		const reported: unknown[] = [];
		listener.onConnection = (connection) => reported.push(connection);
		listener.start();

		upgrade(server, "::ffff:178.165.55.1");
		await settle();

		const [connection] = connections;
		assert.equal(connections.length, 1);
		assert.equal(connection.direction, Enums.P2P.Direction.Inbound);
		// The address in the form the repository and the verifiers key on.
		assert.equal(connection.remoteAddress, "178.165.55.1");
		assert.equal(verified, ["first: 178.165.55.1 inbound", "second: 178.165.55.1 inbound"]);
		assert.is(repository.get("178.165.55.1"), connection);
		assert.equal(connection.opened, 1);
		assert.equal(reported, [connection]);
		assert.equal(logged, ["debug: Accepted inbound connection from 178.165.55.1"]);
	});

	it("should hand the requests of a connection to the router", async ({ listener, server, connections, routed }) => {
		listener.start();
		upgrade(server, "178.165.55.1");
		const [connection] = connections;

		await connection.onRequest?.("echo", Buffer.from("hi"));

		assert.equal(routed.length, 1);
		assert.is(routed[0][0], connection);
		assert.equal(routed[0].slice(1), ["echo", Buffer.from("hi")]);
	});

	it("should forget a connection when it closes", async ({ listener, server, repository, connections }) => {
		listener.start();
		upgrade(server, "178.165.55.1");
		await settle();
		assert.equal(repository.size, 1);

		connections[0].drop();

		assert.equal(repository.size, 0);
	});

	it("should ban the sockets of an address whose connection closed soon after it was accepted", async ({
		listener,
		server,
		connections,
		inboundBans,
	}) => {
		const fakeTimers = clock({ now: 1_000_000, toFake: ["Date", "performance"] });
		listener.start();
		upgrade(server, "178.165.55.1");
		await settle();

		fakeTimers.tick(constants.MIN_INBOUND_LIFETIME - 1);
		connections[0].drop();

		assert.equal(inboundBans, [
			{
				ip: "178.165.55.1",
				until: 1_000_000 + constants.MIN_INBOUND_LIFETIME - 1 + constants.SHORT_LIVED_INBOUND_BAN,
			},
		]);
	});

	it("should not ban an address whose connection lasted", async ({ listener, server, connections, inboundBans }) => {
		const fakeTimers = clock({ now: 1_000_000, toFake: ["Date", "performance"] });
		listener.start();
		upgrade(server, "178.165.55.1");
		await settle();

		fakeTimers.tick(constants.MIN_INBOUND_LIFETIME);
		connections[0].drop();

		assert.equal(inboundBans, []);
	});

	it("should register a connection before its handshake is done, and report nothing for one that is not", async ({
		listener,
		server,
		repository,
		handshake,
	}) => {
		const reported: unknown[] = [];
		listener.onConnection = (connection) => reported.push(connection);
		handshake.result = undefined;
		listener.start();

		upgrade(server, "178.165.55.1");
		await settle();

		assert.true(repository.has("178.165.55.1"));
		assert.equal(reported, []);
	});

	it("should report nothing for a connection whose handshake failed", async ({
		listener,
		server,
		connections,
		handshake,
		logged,
	}) => {
		const reported: unknown[] = [];
		listener.onConnection = (connection) => reported.push(connection);
		handshake.result = "failed";
		listener.start();

		upgrade(server, "178.165.55.1");
		await settle();

		assert.equal(connections[0].opened, 1);
		assert.equal(reported, []);
		assert.equal(logged, []);
	});

	it("should accept connections while nobody asks to hear of them", async ({ listener, server, repository }) => {
		listener.start();

		upgrade(server, "178.165.55.1");
		await settle();

		assert.equal(repository.size, 1);
	});

	it("should tell a socket the reason of the first verifier that refuses it and keep nothing of it", async ({
		listener,
		server,
		repository,
		connections,
		verified,
		rejections,
		inboundBans,
		logged,
	}) => {
		rejections.set("first", Enums.P2P.CloseReason.Banned);
		rejections.set("second", Enums.P2P.CloseReason.Full);
		listener.start();

		upgrade(server, "178.165.55.1");
		await settle();

		assert.equal(verified, ["first: 178.165.55.1 inbound"]);
		assert.equal(connections[0].rejected, [Enums.P2P.CloseReason.Banned]);
		assert.equal(connections[0].opened, 0);
		assert.equal(repository.size, 0);
		assert.equal(inboundBans, []);
		assert.equal(logged, ["debug: Rejected inbound socket from 178.165.55.1: banned"]);
	});

	it("should ask the next verifier when the first one passes the address", async ({
		listener,
		server,
		connections,
		rejections,
	}) => {
		rejections.set("second", Enums.P2P.CloseReason.Full);
		listener.start();

		upgrade(server, "178.165.55.1");
		await settle();

		assert.equal(connections[0].rejected, [Enums.P2P.CloseReason.Full]);
	});

	it("should drop a socket that has no remote address any more", ({ listener, server, connections, logged }) => {
		listener.start();

		const socket = upgrade(server);

		assert.true(socket.destroyed);
		assert.equal(connections, []);
		assert.equal(logged, ["debug: Dropped an inbound socket without a remote address"]);
	});

	it("should drop a socket whose remote address is not an address", ({ listener, server, connections }) => {
		listener.start();

		const socket = upgrade(server, "not-an-address");

		assert.true(socket.destroyed);
		assert.equal(connections, []);
	});

	it("should not let an error of a socket go unhandled", ({ listener, server, connections }) => {
		listener.start();
		upgrade(server, "178.165.55.1");

		// An emitter without a listener for it would throw here.
		connections[0].ws.emit("error", new Error("read ECONNRESET"));
	});

	it("should log an error of the server", ({ listener, server, logged }) => {
		listener.start();

		server.emit("error", new Error("first"));
		server.emit("error", new Error("second"));

		assert.equal(logged, ["error: Listener error: first", "error: Listener error: second"]);
	});

	it("#stop - should do nothing while it is not listening", async ({ listener }) => {
		await listener.stop();

		assert.equal(listener.state, Enums.P2P.ListenerState.Stopped);
	});

	it("#stop - should close the inbound connections, drop the sockets left and detach from the server", async ({
		listener,
		server,
		repository,
		connections,
		rejections,
	}) => {
		const outbound = {
			closedWith: [] as Enums.P2P.CloseReason[],
			direction: Enums.P2P.Direction.Outbound,
			remoteAddress: "9.9.9.9",
		};
		repository.add(outbound as any);
		listener.start();
		upgrade(server, "178.165.55.1");
		// A socket the repository does not hold: refused, but not gone yet.
		rejections.set("first", Enums.P2P.CloseReason.Full);
		const lingering = upgrade(server, "178.165.55.2");
		await settle();

		await listener.stop();

		assert.equal(listener.state, Enums.P2P.ListenerState.Stopped);
		assert.equal(connections[0].closedWith, [Enums.P2P.CloseReason.Shutdown]);
		assert.equal(connections[1].closedWith, []);
		assert.true(lingering.destroyed);
		// The connections we dialed are the server's to close.
		assert.equal(outbound.closedWith, []);
		assert.true(repository.has("9.9.9.9"));

		// The server is no longer ours: a further upgrade is nobody's.
		assert.equal(server.listenerCount("upgrade"), 0);
		assert.equal(server.listenerCount("error"), 0);
	});

	it("#stop - should refuse the sockets that arrive while it stops, and keep quiet about errors of the server", async ({
		listener,
		server,
		repository,
		connections,
		logged,
	}) => {
		listener.start();
		upgrade(server, "178.165.55.1");
		await settle();

		let finishClose!: () => void;
		connections[0].close = async () => new Promise((resolve) => (finishClose = resolve));

		const stopped = listener.stop();
		assert.equal(listener.state, Enums.P2P.ListenerState.Stopping);
		assert.throws(() => listener.start(), "Listener cannot start while stopping");

		upgrade(server, "178.165.55.2");
		server.emit("error", new Error("late"));

		assert.equal(connections[1].rejected, [Enums.P2P.CloseReason.Shutdown]);
		assert.false(repository.has("178.165.55.2"));
		assert.equal(
			logged.filter((message) => message.startsWith("error:")),
			[],
		);

		finishClose();
		await stopped;
	});

	it("#start - should listen again after a stop", async ({ listener, server, connections }) => {
		listener.start();
		await listener.stop();

		listener.start();
		upgrade(server, "178.165.55.1");
		await settle();

		assert.equal(connections.length, 1);
		assert.equal(connections[0].opened, 1);
	});
});
