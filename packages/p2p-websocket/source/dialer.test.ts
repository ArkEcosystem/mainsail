import { Enums, Identifiers } from "@mainsail/constants";
import { ConnectionError } from "@mainsail/exceptions";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { constants } from "./constants.js";
import { Dialer } from "./dialer.js";

describe<{
	dialer: Dialer;
	verified: string[];
	repository: any;
	router: any;
	rejection: Enums.P2P.CloseReason | undefined;
	connections: any[];
	openError: Error | undefined;
}>("Dialer", ({ it, assert, beforeEach, clock }) => {
	beforeEach((context) => {
		context.verified = [];
		context.connections = [];
		context.openError = undefined;
		context.repository = { add: () => {}, get: () => undefined, remove: () => {} };
		context.router = { handle: async () => ({ payload: Buffer.alloc(0), statusCode: 200 }) };
		context.rejection = Enums.P2P.CloseReason.Rejected;

		const app = new Application();
		// Reached only by a dial the verifiers pass. The socket is given up at once, before it reaches the
		// network: these tests are about what the dialer does with the connection around it.
		app.bind(Identifiers.P2P.WebSocket.Connection.Factory).toConstantValue((ws: any, options: any) => {
			ws.on("error", () => {});
			ws.terminate();

			const closeListeners: (() => void)[] = [];
			const connection: any = {
				...options,
				close: () => closeListeners.forEach((listener) => listener()),
				onClose: (listener: () => void) => closeListeners.push(listener),
				open: async () => {
					if (context.openError) {
						throw context.openError;
					}
				},
			};
			context.connections.push(connection);

			return connection;
		});
		app.bind(Identifiers.P2P.WebSocket.Connection.Repository).toConstantValue(context.repository);
		// Records the address the verifiers get and refuses it, so no socket is ever opened.
		app.bind(Identifiers.P2P.WebSocket.Connection.Verifiers).toConstantValue({
			verify: (ip: string) => {
				context.verified.push(ip);
				return context.rejection;
			},
		});
		app.bind(Identifiers.P2P.WebSocket.Router).toConstantValue(context.router);

		context.dialer = app.resolve(Dialer);
	});

	it("should hand the verifiers the bare address of an IPv4 url", async ({ dialer, verified }) => {
		await assert.rejects(() => dialer.dial("ws://178.165.55.55:4002"), "Refused to dial 178.165.55.55: rejected");

		assert.equal(verified, ["178.165.55.55"]);
	});

	it("should hand the verifiers the bare address of an IPv6 url, without the brackets", async ({
		dialer,
		verified,
	}) => {
		await assert.rejects(() => dialer.dial("ws://[2001:db8::1]:4002"), "Refused to dial 2001:db8::1: rejected");

		assert.equal(verified, ["2001:db8::1"]);
	});

	it("should end quietly after a crossed dial when the peer's connection landed meanwhile", async (context) => {
		const { dialer, verified, repository } = context;
		const fakeTimers = clock({ toFake: ["setTimeout"] });
		context.rejection = Enums.P2P.CloseReason.DuplicatePeer;
		repository.get = () => ({ state: Enums.P2P.ConnectionState.Open });

		const dial = dialer.dial("ws://178.165.55.55:4002");
		await fakeTimers.tickAsync(constants.DIAL_RETRY_MAX_DELAY);
		await dial;

		assert.equal(verified.length, 1);
	});

	it("should dial again after a crossed dial when the address is only held by a closing connection", async (context) => {
		const { dialer, verified, repository } = context;
		const fakeTimers = clock({ toFake: ["setTimeout"] });
		context.rejection = Enums.P2P.CloseReason.DuplicatePeer;
		repository.get = () => ({ state: Enums.P2P.ConnectionState.Closing });

		const dial = dialer.dial("ws://178.165.55.55:4002").catch((error) => error);
		await fakeTimers.tickAsync(constants.DIAL_RETRY_MAX_DELAY);
		const error = await dial;

		assert.equal(verified.length, 2);
		assert.equal(error.reason, Enums.P2P.CloseReason.DuplicatePeer);
	});

	it("should hand the verifiers a host name as it is written", async ({ dialer, verified }) => {
		await assert.rejects(() => dialer.dial("ws://node.example:4002"), "Refused to dial node.example: rejected");

		assert.equal(verified, ["node.example"]);
	});

	it("should register the connection before its handshake and report it once that is done", async (context) => {
		const { dialer, repository, connections } = context;
		const order: string[] = [];
		context.rejection = undefined;
		repository.add = (connection: any) => order.push(`added ${connection.remoteAddress}`);
		repository.remove = (connection: any) => order.push(`removed ${connection.remoteAddress}`);
		dialer.onConnection = (connection) => order.push(`reported ${connection.remoteAddress}`);

		await dialer.dial("ws://178.165.55.55:4002");

		const [connection] = connections;
		assert.equal(connection.direction, Enums.P2P.Direction.Outbound);
		assert.equal(connection.remoteAddress, "178.165.55.55");
		assert.equal(order, ["added 178.165.55.55", "reported 178.165.55.55"]);

		// The address is free again once the connection closes.
		connection.close();
		assert.equal(order, ["added 178.165.55.55", "reported 178.165.55.55", "removed 178.165.55.55"]);
	});

	it("should hand the requests of a dialed connection to the router", async (context) => {
		const { dialer, router, connections } = context;
		const routed: any[][] = [];
		context.rejection = undefined;
		router.handle = async (...parameters: any[]) => {
			routed.push(parameters);
			return { payload: Buffer.alloc(0), statusCode: 200 };
		};

		await dialer.dial("ws://178.165.55.55:4002");
		await connections[0].onRequest("echo", Buffer.from("hi"));

		assert.is(routed[0][0], connections[0]);
		assert.equal(routed[0].slice(1), ["echo", Buffer.from("hi")]);
	});

	it("should fail and report nothing when the handshake fails", async (context) => {
		const { dialer } = context;
		const reported: unknown[] = [];
		context.rejection = undefined;
		context.openError = new ConnectionError(Enums.P2P.CloseReason.HandshakeTimeout, "Handshake timed out");
		dialer.onConnection = (connection) => reported.push(connection);

		await assert.rejects(() => dialer.dial("ws://178.165.55.55:4002"), "Handshake timed out");

		assert.equal(reported, []);
	});

	it("should fail with whatever a dial fails with, without a second attempt", async (context) => {
		const { dialer, connections } = context;
		context.rejection = undefined;
		context.openError = new Error("not a connection error");

		await assert.rejects(() => dialer.dial("ws://178.165.55.55:4002"), "not a connection error");

		assert.equal(connections.length, 1);
	});

	it("should dial again after a crossed dial when the peer's connection has not landed", async (context) => {
		const { dialer, verified, connections } = context;
		const fakeTimers = clock({ toFake: ["setTimeout"] });
		context.rejection = Enums.P2P.CloseReason.DuplicatePeer;

		const dial = dialer.dial("ws://178.165.55.55:4002");
		// The second attempt finds the address free.
		context.rejection = undefined;
		await fakeTimers.tickAsync(constants.DIAL_RETRY_MAX_DELAY);
		await dial;

		assert.equal(verified.length, 2);
		assert.equal(connections.length, 1);
	});
});
