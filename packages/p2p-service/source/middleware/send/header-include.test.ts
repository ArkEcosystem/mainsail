import { Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { HeaderIncludeSendMiddleware } from "./header-include.js";

describe<{
	middleware: HeaderIncludeSendMiddleware;
	header: { blockNumber: number };
}>("HeaderIncludeSendMiddleware", ({ it, assert, beforeEach }) => {
	beforeEach((context) => {
		context.header = { blockNumber: 7 };

		const app = new Application();
		app.bind(Identifiers.P2P.Header.Factory).toConstantValue(() => ({ toData: () => ({ ...context.header }) }));

		context.middleware = app.resolve(HeaderIncludeSendMiddleware);
	});

	it("should add our header to the request", async ({ middleware }) => {
		const context: any = { request: { data: { fromBlockNumber: 5, limit: 1 } } };

		await middleware.before(context);

		assert.equal(context.request.data, { fromBlockNumber: 5, headers: { blockNumber: 7 }, limit: 1 });
	});

	it("should add the header as it stands when the request is sent", async ({ middleware, header }) => {
		const first: any = { request: { data: {} } };
		const second: any = { request: { data: {} } };

		await middleware.before(first);
		header.blockNumber = 8;
		await middleware.before(second);

		assert.equal(first.request.data, { headers: { blockNumber: 7 } });
		assert.equal(second.request.data, { headers: { blockNumber: 8 } });
	});
});
