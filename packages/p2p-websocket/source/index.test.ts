import { describe } from "@mainsail/test-runner";

import * as index from "./index.js";

describe("Index", ({ it, assert }) => {
	it("should export the service provider and the service", () => {
		assert.defined(index.ServiceProvider);
		assert.defined(index.Service);
	});

	it("should export what the packages above the transport build on", () => {
		assert.defined(index.CloseReason);
		assert.defined(index.ConnectionState);
		assert.defined(index.Direction);
		assert.defined(index.ConnectionError);
		assert.defined(index.RequestError);
		assert.defined(index.constants);
		assert.defined(index.defaults);
		assert.defined(index.Interfaces);
	});
});
