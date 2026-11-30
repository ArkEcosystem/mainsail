import { EnvironmentVariables } from "@mainsail/constants";
import { describe } from "@mainsail/test-runner";

import { defaults } from "./defaults.js";

const ENV_KEYS = [
	EnvironmentVariables.MAINSAIL_P2P_API_NODES,
	EnvironmentVariables.MAINSAIL_P2P_API_NODES_MAX_CONTENT_LENGTH,
];

// The module reads the environment when it is imported, so a fresh copy is imported once the
// environment has been prepared.
const importFresh = async (): Promise<typeof defaults> => {
	const { defaults: freshDefaults } = await import(`./defaults.js?fresh=${Math.random()}`);

	return freshDefaults;
};

describe<{
	previous: Record<string, string | undefined>;
}>("defaults", ({ it, assert, beforeEach, afterEach }) => {
	beforeEach((context) => {
		context.previous = {};
		for (const key of ENV_KEYS) {
			context.previous[key] = process.env[key];
			delete process.env[key];
		}
	});

	afterEach(({ previous }) => {
		for (const key of ENV_KEYS) {
			if (previous[key] === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = previous[key];
			}
		}
	});

	it("should name no API nodes and allow answers of 25 kB unless the environment says otherwise", async () => {
		const fresh = await importFresh();

		assert.equal(fresh.apiNodes, []);
		assert.equal(fresh.apiNodesMaxContentLength, 25_000);
	});

	it("should read the API nodes of the operator as a list separated by commas", async () => {
		process.env[EnvironmentVariables.MAINSAIL_P2P_API_NODES] = "http://127.0.0.1:4003,https://api.example.org";

		const fresh = await importFresh();

		assert.equal(fresh.apiNodes, ["http://127.0.0.1:4003", "https://api.example.org"]);
	});

	it("should read the largest answer from the environment", async () => {
		process.env[EnvironmentVariables.MAINSAIL_P2P_API_NODES_MAX_CONTENT_LENGTH] = "5000";

		const fresh = await importFresh();

		assert.equal(Number(fresh.apiNodesMaxContentLength), 5000);
	});
});
