import { Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { HeaderIncludeReceiveMiddleware } from "./header-include.js";

describe<{
	middleware: HeaderIncludeReceiveMiddleware;
	header: { blockNumber: number };
}>("HeaderIncludeReceiveMiddleware", ({ it, assert, beforeEach }) => {
	beforeEach((context) => {
		context.header = { blockNumber: 7 };

		const app = new Application();
		app.bind(Identifiers.P2P.Header.Factory).toConstantValue(() => ({ toData: () => ({ ...context.header }) }));

		context.middleware = app.resolve(HeaderIncludeReceiveMiddleware);
	});

	it("should add our header to the response of the route", async ({ middleware }) => {
		const context: any = { response: { data: { peers: [] } } };

		await middleware.after(context);

		assert.equal(context.response.data, { headers: { blockNumber: 7 }, peers: [] });
	});

	it("should add the header as it stands when the response is made", async ({ middleware, header }) => {
		const first: any = { response: { data: {} } };
		const second: any = { response: { data: {} } };

		await middleware.after(first);
		header.blockNumber = 8;
		await middleware.after(second);

		assert.equal(first.response.data, { headers: { blockNumber: 7 } });
		assert.equal(second.response.data, { headers: { blockNumber: 8 } });
	});

	it("should replace a header the route set itself", async ({ middleware }) => {
		const context: any = { response: { data: { headers: { blockNumber: 1 } } } };

		await middleware.after(context);

		assert.equal(context.response.data, { headers: { blockNumber: 7 } });
	});
});
