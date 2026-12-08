import { describe } from "@mainsail/test-runner";

import * as index from "./index.js";

describe("Index", ({ it, assert }) => {
	it("should export the service provider and nothing else", () => {
		assert.equal(Object.keys(index), ["ServiceProvider"]);
		assert.defined(index.ServiceProvider);
	});
});
