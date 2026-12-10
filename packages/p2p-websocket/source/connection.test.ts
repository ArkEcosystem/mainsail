import { Enums, Identifiers } from "@mainsail/constants";
import { ConnectionError } from "@mainsail/exceptions";
import { Application, Providers } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";
import { EventEmitter } from "node:events";
import WebSocket from "ws";
import type { Contracts } from "@mainsail/contracts";

import { Connection } from "./connection.js";
import { constants } from "./constants.js";
import { defaults } from "./defaults.js";
import { decode, encode } from "./message.js";

// Stands in for the socket of the ws library: records what the connection does with it and lets a
// test play the peer and the network.
class FakeSocket extends EventEmitter {
	public readyState: number = WebSocket.OPEN;
	// A peer that does not answer leaves the closing handshake open.
	public answersClose = true;
	// A peer that does not read leaves what it is sent unwritten, until it reads.
	public reads = true;
	public pings = 0;
	public closeCalls = 0;
	public terminateCalls = 0;

	public readonly sent: Buffer[] = [];

	readonly #unwritten: (() => void)[] = [];

	public send(data: Buffer, callback: () => void = () => {}): void {
		this.sent.push(data);

		if (this.reads) {
			callback();
		} else {
			this.#unwritten.push(callback);
		}
	}

	// The peer reads what the socket has for it.
	public read(): void {
		for (const written of this.#unwritten.splice(0)) {
			written();
		}
	}

	public ping(): void {
		this.pings++;
	}

	public close(): void {
		this.closeCalls++;

		if (this.answersClose) {
			this.drop();
		} else {
			this.readyState = WebSocket.CLOSING;
		}
	}

	public terminate(): void {
		this.terminateCalls++;
		this.drop();
	}

	// The frames the connection sent, decoded.
	public frames(): Contracts.P2PWebSocket.Message[] {
		return this.sent.map((frame) => decode(frame));
	}

	// A frame from the peer.
	public receive(message: Contracts.P2PWebSocket.Message): void {
		this.emit("message", encode(message));
	}

	// The socket is gone, whoever ended it.
	public drop(): void {
		if (this.readyState !== WebSocket.CLOSED) {
			this.readyState = WebSocket.CLOSED;
			this.emit("close");
		}
	}

	public fail(message: string, code?: string): void {
		this.emit("error", Object.assign(new Error(message), { code }));
	}
}

type Probe = {
	connection: Connection;
	socket: FakeSocket;
	closed: Enums.P2P.CloseReason[];
	closeErrors: (Error | undefined)[];
};

const REMOTE_ADDRESS = "178.165.55.1";

const hello = { protocolVersion: constants.PROTOCOL_VERSION, type: "hello" as const, version: "1.2.3" };

const request = (id: number, payload = "hi"): Contracts.P2PWebSocket.RequestMessage => ({
	id,
	path: "echo",
	payload: Buffer.from(payload),
	type: "request",
});

// Lets everything that is queued behind the awaits of the connection run.
const settle = async (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

// Runs the handshake: the dialer has sent its hello by the time the peer's arrives.
const open = async ({ connection, socket }: Probe): Promise<void> => {
	const opened = connection.open();
	await settle();
	socket.receive({ ...hello, version: "1.4.0" });
	await opened;
};

describe<{
	make: (direction: Enums.P2P.Direction, socket?: FakeSocket) => Probe;
	inbound: Probe;
	outbound: Probe;
	logged: string[];
	sender: any;
	router: any;
	fakeTimers: any;
}>("Connection", ({ it, assert, beforeEach, afterEach, clock }) => {
	beforeEach((context) => {
		context.fakeTimers = clock({
			toFake: ["Date", "performance", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
		});
		context.logged = [];
		context.sender = { send: async () => "response" };
		context.router = { get: () => undefined };

		const app = new Application();
		app.bind(Identifiers.Application.Version).toConstantValue(hello.version);
		app.bind(Identifiers.P2P.WebSocket.Logger).toConstantValue({
			debug: (message: string) => context.logged.push(message),
			error: (message: string) => context.logged.push(`error: ${message}`),
		});
		app.bind(Identifiers.P2P.WebSocket.Sender).toConstantValue(context.sender);
		app.bind(Identifiers.P2P.WebSocket.Router).toConstantValue(context.router);
		app.bind(Identifiers.Cryptography.Configuration).toConstantValue({
			getMilestone: () => ({}),
			getNetwork: () => ({ name: "devnet" }),
		});
		app.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue(new Providers.PluginConfiguration().from("", { ...defaults, minimumVersions: ["^1.0.0"] }))
			.whenTagged("plugin", "p2p-websocket");

		context.make = (direction, socket = new FakeSocket()) => {
			const connection = app
				.resolve(Connection)
				.init(socket as unknown as WebSocket, { direction, remoteAddress: REMOTE_ADDRESS });

			const probe: Probe = { closeErrors: [], closed: [], connection, socket };
			connection.onClose((reason, error) => {
				probe.closed.push(reason);
				probe.closeErrors.push(error);
			});

			return probe;
		};

		context.inbound = context.make(Enums.P2P.Direction.Inbound);
		context.outbound = context.make(Enums.P2P.Direction.Outbound);
	});

	afterEach(({ inbound, outbound }) => {
		inbound.connection.terminate(Enums.P2P.CloseReason.LocalClose);
		outbound.connection.terminate(Enums.P2P.CloseReason.LocalClose);
	});

	it("should start out handshaking, with the direction and the address it was created for", ({
		inbound,
		outbound,
	}) => {
		assert.equal(inbound.connection.direction, Enums.P2P.Direction.Inbound);
		assert.equal(outbound.connection.direction, Enums.P2P.Direction.Outbound);
		assert.equal(inbound.connection.remoteAddress, REMOTE_ADDRESS);
		assert.equal(inbound.connection.state, Enums.P2P.ConnectionState.Handshaking);
		assert.undefined(inbound.connection.remoteVersion);
	});

	it("#open - dialer should send its hello and open on the acceptor's", async ({ outbound }) => {
		const { connection, socket } = outbound;

		const opened = connection.open();
		await settle();
		assert.equal(socket.frames(), [hello]);
		assert.equal(connection.state, Enums.P2P.ConnectionState.Handshaking);

		socket.receive({ ...hello, version: "1.4.0" });
		await opened;

		assert.equal(connection.state, Enums.P2P.ConnectionState.Open);
		assert.equal(connection.remoteVersion, "1.4.0");
		assert.equal(socket.sent.length, 1);
	});

	it("#open - acceptor should wait for the dialer's hello and answer with its own", async ({ inbound }) => {
		const { connection, socket } = inbound;

		const opened = connection.open();
		await settle();
		assert.equal(socket.frames(), []);

		socket.receive({ ...hello, version: "1.4.0" });
		await opened;

		assert.equal(socket.frames(), [hello]);
		assert.equal(connection.state, Enums.P2P.ConnectionState.Open);
		assert.equal(connection.remoteVersion, "1.4.0");
	});

	it("#open - should wait for a socket that is still connecting", async ({ outbound }) => {
		const { connection, socket } = outbound;
		socket.readyState = WebSocket.CONNECTING;

		const opened = connection.open();
		await settle();
		assert.equal(socket.frames(), []);

		socket.readyState = WebSocket.OPEN;
		socket.emit("open");
		await settle();
		assert.equal(socket.frames(), [hello]);

		socket.receive(hello);
		await opened;
		assert.equal(connection.state, Enums.P2P.ConnectionState.Open);
	});

	it("#open - should fail and close when the socket cannot connect", async ({ outbound }) => {
		const { connection, socket, closed } = outbound;
		socket.readyState = WebSocket.CONNECTING;

		const opened = connection.open().catch((error) => error);
		await settle();
		socket.fail("connect ECONNREFUSED", "ECONNREFUSED");
		const error = await opened;

		assert.instance(error, ConnectionError);
		assert.equal(error.reason, Enums.P2P.CloseReason.SocketError);
		assert.equal(error.message, "connect ECONNREFUSED");
		assert.equal(closed, [Enums.P2P.CloseReason.SocketError]);
		assert.equal(connection.state, Enums.P2P.ConnectionState.Closed);
	});

	it("#open - should fail and close when the socket does not open within the connect timeout", async ({
		outbound,
		fakeTimers,
	}) => {
		const { connection, socket, closed } = outbound;
		socket.readyState = WebSocket.CONNECTING;

		const opened = connection.open().catch((error) => error);
		await settle();
		fakeTimers.tick(constants.CONNECT_TIMEOUT - 1);
		await settle();
		assert.equal(closed, []);

		fakeTimers.tick(1);
		const error = await opened;

		assert.instance(error, ConnectionError);
		assert.equal(error.reason, Enums.P2P.CloseReason.SocketError);
		assert.equal(error.message, `Socket did not open within ${constants.CONNECT_TIMEOUT} ms`);
		assert.equal(socket.terminateCalls, 1);
		assert.equal(closed, [Enums.P2P.CloseReason.SocketError]);
		assert.equal(connection.state, Enums.P2P.ConnectionState.Closed);
	});

	it("#open - should give a socket that opened in time no deadline for what follows", async ({
		outbound,
		fakeTimers,
	}) => {
		const { connection, socket, closed } = outbound;
		socket.readyState = WebSocket.CONNECTING;

		const opened = connection.open();
		await settle();
		socket.readyState = WebSocket.OPEN;
		socket.emit("open");
		await settle();
		socket.receive(hello);
		await opened;

		fakeTimers.tick(constants.CONNECT_TIMEOUT);

		assert.equal(closed, []);
		assert.equal(connection.state, Enums.P2P.ConnectionState.Open);
	});

	it("#open - should fail for a socket that is neither open nor connecting", async ({ outbound }) => {
		const { connection, socket, closed } = outbound;
		socket.readyState = WebSocket.CLOSING;

		const error = await connection.open().catch((error) => error);

		assert.equal(error.reason, Enums.P2P.CloseReason.SocketError);
		assert.equal(error.message, "Socket is not open");
		assert.equal(closed, [Enums.P2P.CloseReason.SocketError]);
	});

	it("#open - should close with a protocol error when the handshake breaks on anything else", async ({
		outbound,
	}) => {
		const { connection, socket, closed, closeErrors } = outbound;
		socket.send = () => {
			throw new Error("socket is gone");
		};

		const error = await connection.open().catch((error) => error);

		assert.equal(error.message, "socket is gone");
		assert.equal(closed, [Enums.P2P.CloseReason.ProtocolError]);
		assert.is(closeErrors[0], error);
	});

	it("#open - should fail and close when the peer says nothing within the handshake timeout", async ({
		inbound,
		fakeTimers,
	}) => {
		const { connection, closed } = inbound;

		const opened = connection.open().catch((error) => error);
		await settle();
		fakeTimers.tick(constants.HANDSHAKE_TIMEOUT);
		const error = await opened;

		assert.equal(error.reason, Enums.P2P.CloseReason.HandshakeTimeout);
		assert.equal(closed, [Enums.P2P.CloseReason.HandshakeTimeout]);
		assert.equal(connection.state, Enums.P2P.ConnectionState.Closed);
	});

	it("#open - acceptor should tell a dialer whose software it does not connect with, then drop the socket", async ({
		inbound,
	}) => {
		const { connection, socket, closed } = inbound;

		const opened = connection.open().catch((error) => error);
		await settle();
		socket.receive({ ...hello, version: "0.9.0" });
		const error = await opened;

		assert.equal(error.reason, Enums.P2P.CloseReason.VersionMismatch);
		assert.equal(socket.frames(), [{ reason: Enums.P2P.CloseReason.VersionMismatch, type: "reject" }]);
		assert.equal(socket.terminateCalls, 1);
		assert.equal(closed, [Enums.P2P.CloseReason.VersionMismatch]);
		assert.undefined(connection.remoteVersion);
	});

	it("#open - dialer should fail with the reason the acceptor refuses it for", async ({ outbound }) => {
		const { connection, socket, closed } = outbound;

		const opened = connection.open().catch((error) => error);
		await settle();
		socket.receive({ reason: Enums.P2P.CloseReason.Full, type: "reject" });
		const error = await opened;

		assert.equal(error.reason, Enums.P2P.CloseReason.Full);
		assert.equal(error.message, "Rejected by peer: full");
		assert.equal(closed, [Enums.P2P.CloseReason.Full]);
	});

	it("#open - should fail when the peer closes the socket during the handshake", async ({ inbound }) => {
		const { connection, socket, closed } = inbound;

		const opened = connection.open().catch((error) => error);
		await settle();
		socket.drop();
		const error = await opened;

		assert.equal(error.reason, Enums.P2P.CloseReason.RemoteClose);
		assert.equal(error.message, "Socket closed during handshake");
		assert.equal(closed, [Enums.P2P.CloseReason.RemoteClose]);
	});

	it("#reject - should only drop a socket that cannot carry the reason", ({ inbound }) => {
		const { connection, socket, closed } = inbound;
		socket.readyState = WebSocket.CONNECTING;

		connection.reject(Enums.P2P.CloseReason.Banned);

		assert.equal(socket.sent.length, 0);
		assert.equal(socket.terminateCalls, 1);
		assert.equal(closed, [Enums.P2P.CloseReason.Banned]);
	});

	it("#reject and #terminate - should do nothing once the connection is on its way out", ({ inbound }) => {
		const { connection, socket, closed } = inbound;
		connection.terminate(Enums.P2P.CloseReason.Shutdown);

		connection.reject(Enums.P2P.CloseReason.Banned);
		connection.terminate(Enums.P2P.CloseReason.Banned);

		assert.equal(socket.sent.length, 0);
		assert.equal(socket.terminateCalls, 1);
		assert.equal(closed, [Enums.P2P.CloseReason.Shutdown]);
	});

	it("#close - should close the socket gracefully and tell the listeners once", async ({ outbound, fakeTimers }) => {
		const { connection, socket, closed, closeErrors } = outbound;
		await open(outbound);

		await Promise.all([connection.close(), connection.close(Enums.P2P.CloseReason.Shutdown)]);
		fakeTimers.tick(constants.CLOSE_TIMEOUT);

		assert.equal(socket.closeCalls, 1);
		assert.equal(socket.terminateCalls, 0);
		assert.equal(closed, [Enums.P2P.CloseReason.LocalClose]);
		assert.equal(closeErrors, [undefined]);
		assert.equal(connection.state, Enums.P2P.ConnectionState.Closed);
	});

	it("#close - should destroy the socket of a peer that does not answer the closing handshake", async ({
		outbound,
		fakeTimers,
	}) => {
		const { connection, socket } = outbound;
		await open(outbound);
		socket.answersClose = false;

		const closed = connection.close();
		await settle();
		assert.equal(connection.state, Enums.P2P.ConnectionState.Closing);
		assert.equal(socket.terminateCalls, 0);

		fakeTimers.tick(constants.CLOSE_TIMEOUT);
		await closed;

		assert.equal(socket.terminateCalls, 1);
		assert.equal(connection.state, Enums.P2P.ConnectionState.Closed);
	});

	it("#close - should drop a socket that is already closing", async ({ outbound }) => {
		const { connection, socket, closed } = outbound;
		socket.readyState = WebSocket.CLOSING;

		await connection.close(Enums.P2P.CloseReason.Shutdown);

		assert.equal(socket.closeCalls, 0);
		assert.equal(socket.terminateCalls, 1);
		assert.equal(closed, [Enums.P2P.CloseReason.Shutdown]);
	});

	it("should leave a connection the peer has closed as it is, whatever is asked of it afterwards", async ({
		outbound,
	}) => {
		const { connection, socket, closed } = outbound;
		await open(outbound);
		socket.drop();
		const sent = socket.sent.length;

		await connection.close(Enums.P2P.CloseReason.Shutdown);
		connection.terminate(Enums.P2P.CloseReason.Banned);
		connection.reject(Enums.P2P.CloseReason.Full);

		assert.equal(connection.state, Enums.P2P.ConnectionState.Closed);
		assert.equal(closed, [Enums.P2P.CloseReason.RemoteClose]);
		assert.equal(socket.closeCalls, 0);
		assert.equal(socket.terminateCalls, 0);
		assert.equal(socket.sent.length, sent);
	});

	it("#close - should resolve around a socket that was gone before the connection was made", async ({ make }) => {
		const socket = new FakeSocket();
		socket.readyState = WebSocket.CLOSED;
		const { connection } = make(Enums.P2P.Direction.Outbound, socket);

		await connection.close();

		assert.equal(socket.closeCalls, 0);
	});

	it("#request - should refuse while the connection is not open", async ({ inbound }) => {
		const error = await inbound.connection.request("echo", Buffer.alloc(0)).catch((error) => error);

		assert.equal(error.reason, Enums.P2P.CloseReason.NotOpen);
		assert.equal(error.message, "Connection is handshaking");
	});

	it("#request - should send a request frame and resolve with the peer's response", async ({ outbound }) => {
		const { connection, socket } = outbound;
		await open(outbound);

		const response = connection.request("echo", Buffer.from("hi"));
		await settle();
		assert.equal(socket.frames()[1], request(1));

		socket.receive({ id: 1, payload: Buffer.from("ho"), statusCode: 200, type: "response" });

		assert.equal(await response, { payload: Buffer.from("ho"), statusCode: 200 });
		assert.equal(connection.state, Enums.P2P.ConnectionState.Open);
	});

	it("should drop a peer that sends a response to a request we never sent", async ({ outbound }) => {
		const { connection, socket, closed, closeErrors } = outbound;
		await open(outbound);
		const response = connection.request("echo", Buffer.from("hi")).catch((error) => error);
		await settle();

		socket.receive({ id: 99, payload: Buffer.from("??"), statusCode: 200, type: "response" });

		assert.equal(closed, [Enums.P2P.CloseReason.ProtocolError]);
		assert.equal(closeErrors[0]?.message, "Response 99 answers no request");
		// The request that was open fails with the connection.
		assert.equal((await response).reason, Enums.P2P.CloseReason.ProtocolError);
	});

	it("should drop a peer that answers the same request twice", async ({ outbound }) => {
		const { connection, socket, closed } = outbound;
		await open(outbound);
		const response = connection.request("echo", Buffer.from("hi"));
		await settle();

		socket.receive({ id: 1, payload: Buffer.from("ho"), statusCode: 200, type: "response" });
		await response;
		assert.equal(closed, []);

		socket.receive({ id: 1, payload: Buffer.from("ho"), statusCode: 200, type: "response" });

		assert.equal(closed, [Enums.P2P.CloseReason.ProtocolError]);
	});

	it("should not hold a response against a peer that arrives while we are closing the connection", async ({
		outbound,
		fakeTimers,
	}) => {
		const { connection, socket, closed, closeErrors } = outbound;
		await open(outbound);
		const response = connection.request("echo", Buffer.from("hi")).catch((error) => error);
		await settle();
		socket.answersClose = false;

		// The close fails the request; the peer answered it before it learned of the close.
		const closing = connection.close();
		socket.receive({ id: 1, payload: Buffer.from("ho"), statusCode: 200, type: "response" });
		fakeTimers.tick(constants.CLOSE_TIMEOUT);
		await closing;

		assert.equal((await response).reason, Enums.P2P.CloseReason.LocalClose);
		assert.equal(closed, [Enums.P2P.CloseReason.LocalClose]);
		assert.equal(closeErrors, [undefined]);
	});

	it("#request - should hold its requests to the limits of the route", async ({ outbound, router }) => {
		const { connection, socket } = outbound;
		router.get = () => ({ maxConcurrentRequests: 1, maxQueuedRequests: 1 });
		await open(outbound);

		const first = connection.request("echo", Buffer.from("1"));
		const second = connection.request("echo", Buffer.from("2"));
		await settle();
		// The hello and the first request; the second waits for the slot.
		assert.equal(socket.sent.length, 2);

		const third = await connection.request("echo", Buffer.from("3")).catch((error) => error);
		assert.equal(third.reason, Enums.P2P.CloseReason.RequestQueueFull);

		socket.receive({ id: 1, payload: Buffer.alloc(0), statusCode: 200, type: "response" });
		await first;
		await settle();
		assert.equal(socket.frames()[2], request(2, "2"));

		socket.receive({ id: 2, payload: Buffer.alloc(0), statusCode: 200, type: "response" });
		await second;
	});

	it("#request - should drop the connection of a peer that lets a request time out", async ({
		outbound,
		fakeTimers,
	}) => {
		const { connection, closed, closeErrors } = outbound;
		await open(outbound);

		const response = connection.request("echo", Buffer.alloc(0), { timeout: 100 }).catch((error) => error);
		await settle();
		fakeTimers.tick(100);
		const error = await response;

		assert.equal(error.reason, Enums.P2P.CloseReason.RequestTimeout);
		assert.equal(closed, [Enums.P2P.CloseReason.RequestTimeout]);
		assert.is(closeErrors[0], error);
		assert.equal(connection.state, Enums.P2P.ConnectionState.Closed);
	});

	it("#request - should fail a request that cannot be put on the wire and leave nothing of it behind", async ({
		outbound,
		fakeTimers,
	}) => {
		const { connection, socket, closed } = outbound;
		await open(outbound);
		const unhandled: unknown[] = [];
		const onUnhandled = (error: unknown) => unhandled.push(error);
		process.on("unhandledRejection", onUnhandled);

		try {
			const error = await connection
				.request("p".repeat(constants.MAX_PATH_LENGTH + 1), Buffer.alloc(0))
				.catch((error) => error);
			assert.equal(error.message, "Request path too long");
			// Only the hello of the handshake went out.
			assert.equal(socket.sent.length, 1);

			// No entry waits for a response that cannot come: its timeout has nothing to fail.
			fakeTimers.tick(constants.REQUEST_TIMEOUT);
			await settle();
			await settle();
			assert.equal(unhandled, []);
			assert.equal(closed, []);

			// The slot of the request is free again and the next one has the next id.
			const response = connection.request("echo", Buffer.from("hi"));
			await settle();
			assert.equal(socket.frames()[1], request(2));
			socket.receive({ id: 2, payload: Buffer.from("ho"), statusCode: 200, type: "response" });
			assert.equal((await response).statusCode, 200);
		} finally {
			process.off("unhandledRejection", onUnhandled);
		}
	});

	it("#request - should take a response that is read only after its timer ran, as after a stall of the loop", async ({
		outbound,
		fakeTimers,
	}) => {
		const { connection, socket, closed } = outbound;
		await open(outbound);

		const response = connection.request("echo", Buffer.alloc(0), { timeout: 100 });
		await settle();
		// The response was waiting in the socket while the loop was blocked; the timer runs first.
		fakeTimers.tick(100);
		socket.receive({ id: 1, payload: Buffer.from("ho"), statusCode: 200, type: "response" });

		assert.equal(await response, { payload: Buffer.from("ho"), statusCode: 200 });
		await settle();
		assert.equal(closed, []);
		assert.equal(connection.state, Enums.P2P.ConnectionState.Open);
	});

	it("#request - should fail the requests on the wire and the ones waiting when the connection closes", async ({
		outbound,
		router,
	}) => {
		const { connection, socket } = outbound;
		router.get = () => ({ maxConcurrentRequests: 1, maxQueuedRequests: 1 });
		await open(outbound);

		const sent = connection.request("echo", Buffer.alloc(0)).catch((error) => error);
		const waiting = connection.request("echo", Buffer.alloc(0)).catch((error) => error);
		await settle();
		socket.drop();

		for (const error of [await sent, await waiting]) {
			assert.equal(error.reason, Enums.P2P.CloseReason.RemoteClose);
			assert.equal(error.message, "Connection closed");
		}
		// The close is the peer's; nothing is left for us to tear down.
		assert.equal(socket.terminateCalls, 0);
	});

	it("#send - should hand a typed request to the sender", async ({ outbound, sender }) => {
		const { connection } = outbound;
		const calls: any[][] = [];
		sender.send = async (...parameters: any[]) => {
			calls.push(parameters);
			return "response";
		};
		const route = { path: "echo" } as any;

		assert.equal(await connection.send(route, "data", { timeout: 5 }), "response");
		assert.equal(await connection.send(route, "data"), "response");

		assert.is(calls[0][0], connection);
		assert.is(calls[0][1], route);
		assert.equal(calls[0].slice(2), ["data", { timeout: 5 }]);
		assert.equal(calls[1].slice(2), ["data", {}]);
	});

	it("should drop a peer that sends a frame it cannot read", async ({ inbound }) => {
		const { socket, closed, closeErrors } = inbound;
		await open(inbound);

		socket.emit("message", Buffer.from([9]));

		assert.equal(closed, [Enums.P2P.CloseReason.ProtocolError]);
		assert.instance(closeErrors[0], ConnectionError);
	});

	it("should read a frame the socket hands over as an ArrayBuffer", async ({ inbound }) => {
		const { connection, socket } = inbound;
		const frame = encode(hello);

		const opened = connection.open();
		await settle();
		socket.emit("message", frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength));
		await opened;

		assert.equal(connection.state, Enums.P2P.ConnectionState.Open);
	});

	it("should drop a peer that sends a request before the handshake is done", ({ inbound }) => {
		const { socket, closed, closeErrors } = inbound;

		socket.receive(request(1));

		assert.equal(closed, [Enums.P2P.CloseReason.ProtocolError]);
		assert.equal(closeErrors[0]?.message, "Request before handshake");
	});

	it("should answer a request with what the handler returns", async ({ inbound }) => {
		const { connection, socket } = inbound;
		const requests: string[][] = [];
		connection.onRequest = async (path, payload) => {
			requests.push([path, payload.toString()]);
			return { payload: Buffer.from("ho"), statusCode: 200 };
		};
		await open(inbound);

		socket.receive(request(7));
		await settle();

		assert.equal(requests, [["echo", "hi"]]);
		assert.equal(socket.frames()[1], { id: 7, payload: Buffer.from("ho"), statusCode: 200, type: "response" });
	});

	it("should answer 404 while nobody handles the requests", async ({ inbound }) => {
		const { socket } = inbound;
		await open(inbound);

		socket.receive(request(7));
		await settle();

		assert.equal(socket.frames()[1], { id: 7, payload: Buffer.alloc(0), statusCode: 404, type: "response" });
	});

	it("should answer 500 when the handler throws, and log why", async ({ inbound, logged }) => {
		const { connection, socket } = inbound;
		connection.onRequest = async () => {
			throw new Error("boom");
		};
		await open(inbound);

		socket.receive(request(7));
		await settle();

		assert.equal(socket.frames()[1], { id: 7, payload: Buffer.alloc(0), statusCode: 500, type: "response" });
		assert.equal(logged, [`Request "echo" from ${REMOTE_ADDRESS} failed: boom`]);
	});

	it("should drop a peer that has more requests in flight than a connection may", async ({ inbound }) => {
		const { connection, socket, closed, closeErrors } = inbound;
		connection.onRequest = async () => new Promise(() => {});
		await open(inbound);

		for (let id = 1; id <= constants.MAX_REQUESTS_IN_FLIGHT; id++) {
			socket.receive(request(id));
		}
		assert.equal(closed, []);

		socket.receive(request(constants.MAX_REQUESTS_IN_FLIGHT + 1));

		assert.equal(closed, [Enums.P2P.CloseReason.ProtocolError]);
		assert.equal(closeErrors[0]?.message, `More than ${constants.MAX_REQUESTS_IN_FLIGHT} requests in flight`);
	});

	it("should hand the socket one response at a time, the next one once that is written", async ({ inbound }) => {
		const { connection, socket } = inbound;
		connection.onRequest = async (_, payload) => ({ payload, statusCode: 200 });
		await open(inbound);
		socket.reads = false;

		socket.receive(request(1, "a"));
		socket.receive(request(2, "b"));
		socket.receive(request(3, "c"));
		await settle();
		// The hello and the first response; the others wait for the peer to read it.
		assert.equal(socket.sent.length, 2);

		socket.read();
		assert.equal(socket.sent.length, 3);

		socket.read();
		assert.equal(
			socket.frames().slice(1),
			["a", "b", "c"].map((payload, index) => ({
				id: index + 1,
				payload: Buffer.from(payload),
				statusCode: 200,
				type: "response",
			})),
		);
	});

	it("should keep a request in flight until its response is handed to the socket", async ({ inbound }) => {
		const { connection, socket, closed, closeErrors } = inbound;
		connection.onRequest = async () => ({ payload: Buffer.from("ho"), statusCode: 200 });
		await open(inbound);
		socket.reads = false;

		// The socket has the first response; every further one waits and keeps its request in flight.
		for (let id = 1; id <= constants.MAX_REQUESTS_IN_FLIGHT + 1; id++) {
			socket.receive(request(id));
			await settle();
		}
		assert.equal(socket.sent.length, 2);
		assert.equal(closed, []);

		socket.receive(request(constants.MAX_REQUESTS_IN_FLIGHT + 2));

		assert.equal(closed, [Enums.P2P.CloseReason.ProtocolError]);
		assert.equal(closeErrors[0]?.message, `More than ${constants.MAX_REQUESTS_IN_FLIGHT} requests in flight`);
	});

	it("should free the slot of a request when its response is handed to the socket", async ({ inbound }) => {
		const { connection, socket, closed } = inbound;
		connection.onRequest = async () => ({ payload: Buffer.from("ho"), statusCode: 200 });
		await open(inbound);
		socket.reads = false;

		for (let id = 1; id <= constants.MAX_REQUESTS_IN_FLIGHT + 1; id++) {
			socket.receive(request(id));
			await settle();
		}

		// The peer reads one response: the next one leaves, and its slot with it.
		socket.read();
		socket.receive(request(constants.MAX_REQUESTS_IN_FLIGHT + 2));
		await settle();

		assert.equal(socket.sent.length, 3);
		assert.equal(closed, []);
	});

	it("should drop a peer that has more requests in flight on a route than the route allows", async ({
		inbound,
		router,
	}) => {
		const { connection, socket, closed, closeErrors } = inbound;
		router.get = () => ({ maxConcurrentRequests: 2, maxQueuedRequests: 0 });
		connection.onRequest = async () => ({ payload: Buffer.from("ho"), statusCode: 200 });
		await open(inbound);
		socket.reads = false;

		// The first response is with the socket, the other two wait: the route's slots are taken.
		for (let id = 1; id <= 3; id++) {
			socket.receive(request(id));
			await settle();
		}
		assert.equal(closed, []);

		socket.receive(request(4));

		assert.equal(closed, [Enums.P2P.CloseReason.ProtocolError]);
		assert.equal(closeErrors[0]?.message, "More than 2 echo requests in flight");
	});

	it("should drop the responses that still wait for the socket when the connection closes", async ({ inbound }) => {
		const { connection, socket } = inbound;
		connection.onRequest = async () => ({ payload: Buffer.from("ho"), statusCode: 200 });
		await open(inbound);
		socket.reads = false;

		socket.receive(request(1));
		socket.receive(request(2));
		await settle();
		connection.terminate(Enums.P2P.CloseReason.LocalClose);
		// The socket confirms the write it had on its way out.
		socket.read();

		assert.equal(socket.sent.length, 2);
	});

	it("should not answer a request once the connection is gone", async ({ inbound }) => {
		const { connection, socket } = inbound;
		let answer!: (response: { payload: Buffer; statusCode: number }) => void;
		connection.onRequest = async () => new Promise((resolve) => (answer = resolve));
		await open(inbound);

		socket.receive(request(7));
		connection.terminate(Enums.P2P.CloseReason.LocalClose);
		answer({ payload: Buffer.from("ho"), statusCode: 200 });
		await settle();

		// Only the hello of the handshake.
		assert.equal(socket.sent.length, 1);
	});

	it("should drop a peer that sends a hello or a reject once the handshake is done", async ({
		inbound,
		outbound,
	}) => {
		await open(inbound);
		inbound.socket.receive(hello);

		assert.equal(inbound.closed, [Enums.P2P.CloseReason.ProtocolError]);
		assert.equal(inbound.closeErrors[0]?.message, "Unexpected hello");

		await open(outbound);
		outbound.socket.receive({ reason: Enums.P2P.CloseReason.Full, type: "reject" });

		assert.equal(outbound.closed, [Enums.P2P.CloseReason.ProtocolError]);
		assert.equal(outbound.closeErrors[0]?.message, "Unexpected reject");
	});

	it("dialer - should ping on the beat and drop a peer that pings back", async ({ outbound, fakeTimers }) => {
		const { socket, closed, closeErrors } = outbound;
		await open(outbound);

		fakeTimers.tick(constants.HEARTBEAT_INTERVAL);
		assert.equal(socket.pings, 1);

		socket.emit("pong");
		assert.equal(closed, []);

		socket.emit("ping");
		assert.equal(closed, [Enums.P2P.CloseReason.ProtocolError]);
		assert.equal(closeErrors[0]?.message, "Unexpected ping");
	});

	it("dialer - should drop a peer that stops answering the pings", async ({ outbound, fakeTimers }) => {
		const { socket, closed } = outbound;
		await open(outbound);

		fakeTimers.tick(constants.HEARTBEAT_INTERVAL + constants.HEARTBEAT_TIMEOUT);

		assert.equal(socket.pings, 2);
		assert.equal(closed, [Enums.P2P.CloseReason.HeartbeatTimeout]);
	});

	it("acceptor - should drop a peer that stops pinging", async ({ inbound, fakeTimers }) => {
		const { socket, closed } = inbound;
		await open(inbound);

		fakeTimers.tick(constants.HEARTBEAT_TIMEOUT - 1);
		socket.emit("ping");
		fakeTimers.tick(constants.HEARTBEAT_TIMEOUT - 1);
		await settle();
		assert.equal(closed, []);

		fakeTimers.tick(1);
		await settle();
		assert.equal(closed, [Enums.P2P.CloseReason.HeartbeatTimeout]);
	});

	it("acceptor - should drop a peer that sends a pong", async ({ inbound }) => {
		const { socket, closed, closeErrors } = inbound;
		await open(inbound);

		socket.emit("pong");

		assert.equal(closed, [Enums.P2P.CloseReason.ProtocolError]);
		assert.equal(closeErrors[0]?.message, "Unexpected pong");
	});

	it("should stop the heartbeat when the connection closes", async ({ outbound, fakeTimers }) => {
		const { connection, socket } = outbound;
		await open(outbound);

		await connection.close();
		fakeTimers.tick(constants.HEARTBEAT_INTERVAL * 3);

		assert.equal(socket.pings, 0);
	});

	it("should close with the reason an error of the socket stands for", ({ make }) => {
		const reasons: [string | undefined, Enums.P2P.CloseReason][] = [
			// A frame over the largest payload, a malformed frame, and the network.
			["WS_ERR_UNSUPPORTED_MESSAGE_LENGTH", Enums.P2P.CloseReason.PayloadTooLarge],
			["WS_ERR_INVALID_OPCODE", Enums.P2P.CloseReason.ProtocolError],
			["ECONNRESET", Enums.P2P.CloseReason.SocketError],
			[undefined, Enums.P2P.CloseReason.SocketError],
		];

		for (const [code, reason] of reasons) {
			const { socket, closed, closeErrors } = make(Enums.P2P.Direction.Inbound);

			socket.fail("socket error", code);

			assert.equal(closed, [reason]);
			assert.equal(closeErrors[0]?.message, "socket error");
		}
	});

	it("should fail a handshake with the reason of the socket error that ended it", async ({ inbound }) => {
		const { connection, socket } = inbound;

		const opened = connection.open().catch((error) => error);
		await settle();
		socket.fail("Max payload size exceeded", "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH");
		const error = await opened;

		assert.equal(error.reason, Enums.P2P.CloseReason.PayloadTooLarge);
		assert.equal(error.message, "Max payload size exceeded");
	});

	it("should tell every listener, in the order they registered, when the peer closes", async ({
		inbound,
		logged,
	}) => {
		const { connection, socket } = inbound;
		const order: string[] = [];
		connection.onClose((reason) => order.push(`first: ${reason}`));
		connection.onClose((reason) => order.push(`second: ${reason}`));
		await open(inbound);

		socket.drop();

		assert.equal(order, ["first: remoteClose", "second: remoteClose"]);
		assert.equal(connection.state, Enums.P2P.ConnectionState.Closed);
		assert.equal(logged, [`inbound connection to ${REMOTE_ADDRESS} closed: remoteClose`]);
	});

	it("should tell the other listeners of the close when one of them throws, and log its error", async ({
		inbound,
		logged,
	}) => {
		const { connection, socket, closed } = inbound;
		const order: string[] = [];
		connection.onClose(() => {
			throw new Error("cannot let go");
		});
		connection.onClose((reason) => order.push(`after: ${reason}`));
		await open(inbound);

		// An error that left through the socket's event would be thrown here.
		socket.drop();

		assert.equal(closed, [Enums.P2P.CloseReason.RemoteClose]);
		assert.equal(order, ["after: remoteClose"]);
		assert.equal(connection.state, Enums.P2P.ConnectionState.Closed);
		assert.equal(logged, [
			`inbound connection to ${REMOTE_ADDRESS} closed: remoteClose`,
			`error: A close listener of the connection to ${REMOTE_ADDRESS} failed: cannot let go`,
		]);
	});

	it("should log the error a connection was closed for", ({ outbound, logged }) => {
		outbound.connection.terminate(Enums.P2P.CloseReason.ProtocolError, new Error("bad frame"));

		assert.equal(logged, [`outbound connection to ${REMOTE_ADDRESS} closed: protocolError (bad frame)`]);
	});
});
