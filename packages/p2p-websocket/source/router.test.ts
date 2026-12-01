import { Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import type { Route } from "./interfaces/index.js";

import { CloseReason } from "./enums.js";
import { ReceiveCodecMiddleware, RequestLimitMiddleware } from "./middleware/index.js";
import { Router } from "./router.js";

const codec = {
	request: { deserialize: (payload: Buffer) => payload.toString(), serialize: (data: string) => Buffer.from(data) },
	response: { deserialize: (payload: Buffer) => payload.toString(), serialize: (data: string) => Buffer.from(data) },
};

const connection = { onClose: () => {}, remoteAddress: "1.1.1.1", terminate: () => {} } as any;

describe<{
	router: Router;
}>("Router", ({ it, assert, beforeEach }) => {
	beforeEach((context) => {
		const app = new Application();
		app.bind(Identifiers.P2P.WebSocket.Logger).toConstantValue({ debug: () => {} });
		app.bind(Identifiers.P2P.WebSocket.ReceiveMiddleware).to(RequestLimitMiddleware);
		app.bind(Identifiers.P2P.WebSocket.ReceiveMiddleware).to(ReceiveCodecMiddleware);

		context.router = app.resolve(Router);
		context.router.register({
			codec,
			handle: async (_, data: string) => `echo:${data}`,
			maxConcurrentRequests: 2,
			maxPayload: { request: 8, response: 64 },
			maxQueuedRequests: 1,
			path: "echo",
			schema: { request: { type: "string" }, response: { type: "string" } },
		} as Route<unknown, unknown>);
	});

	it("should run a request through the codec and the route", async ({ router }) => {
		const response = await router.handle(connection, "echo", Buffer.from("hi"));

		assert.equal(response.statusCode, 200);
		assert.equal(response.payload.toString(), "echo:hi");
	});

	it("should answer 404 for an unknown path and drop the connection", async ({ router }) => {
		let terminated: string | undefined;
		connection.terminate = (reason: string) => (terminated = reason);

		assert.equal((await router.handle(connection, "nope", Buffer.alloc(0))).statusCode, 404);
		assert.equal(terminated, CloseReason.ProtocolError);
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
		assert.equal(terminated, CloseReason.PayloadTooLarge);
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
			assert.equal(terminated, CloseReason.ProtocolError);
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
				} as Route<unknown, unknown>),
			"Duplicate route: echo",
		);
	});

	it("should refuse and drop a peer that exceeds maxConcurrentRequests on a route, and free the slots afterwards", async ({
		router,
	}) => {
		let release!: () => void;
		const slow = new Promise<void>((resolve) => (release = resolve));
		router.register({
			codec,
			handle: async () => {
				await slow;
				return "done";
			},
			maxConcurrentRequests: 1,
			maxPayload: { request: 8, response: 64 },
			maxQueuedRequests: 0,
			path: "slow",
			schema: { request: { type: "string" }, response: { type: "string" } },
		} as Route<unknown, unknown>);

		let terminated: string | undefined;
		connection.terminate = (reason: string) => (terminated = reason);

		const first = router.handle(connection, "slow", Buffer.from("a"));
		const second = await router.handle(connection, "slow", Buffer.from("b"));
		assert.equal(second.statusCode, 429);
		assert.equal(terminated, CloseReason.ProtocolError);

		release();
		assert.equal((await first).statusCode, 200);
		assert.equal((await router.handle(connection, "slow", Buffer.from("c"))).statusCode, 200);
	});
});
