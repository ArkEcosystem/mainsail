import type { Contracts } from "@mainsail/contracts";

import { Enums } from "@mainsail/constants";
import { RequestError } from "@mainsail/exceptions";
import { describe } from "@mainsail/test-runner";

import { ReceiveCodecMiddleware } from "./receive-codec.js";

const makeContext = (
	payload: string,
	deserialize = (bytes: Buffer): unknown => bytes.toString(),
): Contracts.P2PWebSocket.ReceiveContext =>
	({
		connection: {},
		request: { payload: Buffer.from(payload) },
		response: {},
		route: {
			codec: {
				request: { deserialize },
				response: { serialize: (data: string) => Buffer.from(data) },
			},
			path: "echo",
		},
	}) as any;

describe<{
	middleware: ReceiveCodecMiddleware;
}>("ReceiveCodecMiddleware", ({ it, assert, beforeEach }) => {
	beforeEach((context) => {
		context.middleware = new ReceiveCodecMiddleware();
	});

	it("#before - should decode the request with the codec of the route", async ({ middleware }) => {
		const context = makeContext("hi");

		await middleware.before(context);

		assert.equal(context.request.data, "hi");
	});

	it("#before - should refuse a request it cannot decode with 400 and have the connection closed", async ({
		middleware,
	}) => {
		const cause = new Error("index out of range");
		const context = makeContext("hi", () => {
			throw cause;
		});

		const error = await middleware.before(context).catch((error) => error);

		assert.instance(error, RequestError);
		assert.equal(error.statusCode, 400);
		assert.equal(error.message, "Cannot decode echo request");
		assert.equal(error.closeReason, Enums.P2P.CloseReason.ProtocolError);
		assert.is(error.cause, cause);
		assert.undefined(context.request.data);
	});

	it("#after - should encode the response with the codec of the route", async ({ middleware }) => {
		const context = makeContext("hi");
		context.response.data = "ho";

		await middleware.after(context);

		assert.equal(context.response.payload, Buffer.from("ho"));
	});
});
