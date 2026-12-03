import { describe } from "@mainsail/test-runner";

import * as interfaces from "./index.js";

describe("Interfaces", ({ it, assert }) => {
	it("should hold types only", () => {
		assert.equal(Object.keys(interfaces), []);
	});
});
