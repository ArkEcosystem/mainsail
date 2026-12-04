import type { Contracts } from "@mainsail/contracts";

import { Enums, Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { ReceiveCodecMiddleware } from "./middleware/index.js";
import { Router } from "./router.js";

const codec = {
	request: { deserialize: (payload: Buffer) => payload.toString(), serialize: (data: string) => Buffer.from(data) },
	response: { deserialize: (payload: Buffer) => payload.toString(), serialize: (data: string) => Buffer.from(data) },
};

const connection = { onClose: () => {}, remoteAddress: "1.1.1.1", terminate: () => {} } as any;

describe<{
	router: Router;
	logged: string[];
	calls: string[];
	// Makes the finally of the last step, which runs first, throw.
	tidying: { fails: boolean };
}>("Router", ({ it, assert, beforeEach }) => {
	beforeEach((context) => {
		context.logged = [];
		context.calls = [];
		context.tidying = { fails: false };

		const app = new Application();
		app.bind(Identifiers.P2P.WebSocket.Logger).toConstantValue({
			debug: (message: string) => context.logged.push(message),
			error: (message: string) => context.logged.push(`error: ${message}`),
		});
		app.bind(Identifiers.P2P.WebSocket.ReceiveMiddleware).to(ReceiveCodecMiddleware);
		// Two steps of other packages, bound after the codec; their finally steps run in reverse.
		app.bind(Identifiers.P2P.WebSocket.ReceiveMiddleware).toConstantValue({
			finally: async () => void context.calls.push("finally"),
		});
		app.bind(Identifiers.P2P.WebSocket.ReceiveMiddleware).toConstantValue({
			finally: async () => {
				if (context.tidying.fails) {
					throw new Error("cannot tidy up");
				}
			},
		});

		context.router = app.resolve(Router);
		context.router.register({
			codec,
			handle: async (_, data: string) => `echo:${data}`,
			maxConcurrentRequests: 2,
			maxPayload: { request: 8, response: 64 },
			maxQueuedRequests: 1,
			path: "echo",
			schema: { request: { type: "string" }, response: { type: "string" } },
		} as Contracts.P2PWebSocket.Route<unknown, unknown>);
	});

	it("should run a request through the codec and the route", async ({ router }) => {
		const response = await router.handle(connection, "echo", Buffer.from("hi"));

		assert.equal(response.statusCode, 200);
		assert.equal(response.payload.toString(), "echo:hi");
	});

	it("should let a finally step that throws neither keep the others from running nor fail the request", async ({
		router,
		calls,
		logged,
		tidying,
	}) => {
		tidying.fails = true;

		const response = await router.handle(connection, "echo", Buffer.from("hi"));

		assert.equal(response.statusCode, 200);
		assert.equal(response.payload.toString(), "echo:hi");
		assert.equal(calls, ["finally"]);
		assert.equal(logged, ["error: A finally step of echo failed: cannot tidy up"]);
	});

	it("should answer 404 for an unknown path and drop the connection", async ({ router }) => {
		let terminated: string | undefined;
		connection.terminate = (reason: string) => (terminated = reason);

		assert.equal((await router.handle(connection, "nope", Buffer.alloc(0))).statusCode, 404);
		assert.equal(terminated, Enums.P2P.CloseReason.ProtocolError);
	});

	it("should keep a path that holds a line break within its log line and its reason", async ({ router, logged }) => {
		let error: Error | undefined;
		connection.terminate = (_: string, cause: Error) => (error = cause);

		await router.handle(connection, "nope\ninfo: all is well", Buffer.alloc(0));

		assert.equal(error?.message, String.raw`Unknown route "nope\ninfo: all is well"`);
		assert.equal(logged, [
			String.raw`"nope\ninfo: all is well" from 1.1.1.1 failed (404): Unknown route "nope\ninfo: all is well"`,
		]);
	});

	it("should answer 413 for a request over the route's limit, without decoding it, and drop the connection", async ({
		router,
	}) => {
		let decoded = false;
		codec.request.deserialize = (payload: Buffer) => {
			decoded = true;
			return payload.toString();
		};
		let terminated: string | undefined;
		connection.terminate = (reason: string) => (terminated = reason);

		const response = await router.handle(connection, "echo", Buffer.alloc(9));

		assert.equal(response.statusCode, 413);
		assert.false(decoded);
		assert.equal(terminated, Enums.P2P.CloseReason.PayloadTooLarge);
	});

	it("should answer 400 for a request it cannot decode and drop the connection", async ({ router }) => {
		const deserialize = codec.request.deserialize;
		codec.request.deserialize = () => {
			throw new Error("index out of range");
		};
		let terminated: string | undefined;
		connection.terminate = (reason: string) => (terminated = reason);

		try {
			assert.equal((await router.handle(connection, "echo", Buffer.from("hi"))).statusCode, 400);
			assert.equal(terminated, Enums.P2P.CloseReason.ProtocolError);
		} finally {
			codec.request.deserialize = deserialize;
		}
	});

	it("should look a route up by its path", ({ router }) => {
		assert.equal(router.get("echo")?.path, "echo");
		assert.undefined(router.get("nope"));
	});

	it("should list the paths it has a route for", ({ router }) => {
		assert.equal(router.paths, ["echo"]);
	});

	it("should refuse a duplicate path", ({ router }) => {
		assert.throws(
			() =>
				router.register({
					codec,
					handle: async () => "",
					maxPayload: { request: 1, response: 1 },
					path: "echo",
				} as Contracts.P2PWebSocket.Route<unknown, unknown>),
			"Duplicate route: echo",
		);
	});
});
