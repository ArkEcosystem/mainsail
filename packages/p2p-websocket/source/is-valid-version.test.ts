import { Identifiers } from "@mainsail/constants";
import { Providers } from "@mainsail/kernel";

import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { defaults } from "./defaults.js";
import { isValidVersion } from "./is-valid-version.js";

describe<{
	app: Application;
	network: { name: string };
	milestone: { p2p?: { minimumVersions: string[] } };
}>("isValidVersion", ({ it, assert, each, beforeEach }) => {
	beforeEach((context) => {
		context.network = { name: "devnet" };
		context.milestone = { p2p: { minimumVersions: ["^2.6.0"] } };

		const configuration = {
			getMilestone: () => context.milestone,
			getNetwork: () => context.network,
		};

		context.app = new Application();

		context.app
			.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue(new Providers.PluginConfiguration().from("", defaults))
			.whenTagged("plugin", "p2p-websocket");
		context.app.bind(Identifiers.Cryptography.Configuration).toConstantValue(configuration);
	});

	each(
		"isValidVersion",
		({ dataset: version, context }) => {
			assert.true(isValidVersion(context.app, version));
		},
		["2.6.0", "2.6.666", "2.7.0", "2.8.0", "2.9.0", "2.9.934"],
	);

	each(
		"should be an invalid version",
		({ dataset: version, context }) => {
			assert.false(isValidVersion(context.app, version));
		},
		[undefined, "2.4.0", "2.5.0", "1.0.0", "---aaa", "2490", 2, -10.2, {}, true, () => 1, "2.0.0.0"],
	);

	each(
		"should not take a version with white space around it for a version:",
		({ dataset: version, context }) => {
			assert.false(isValidVersion(context.app, version));
		},
		[" 2.6.0", "2.6.0 ", "\n\r\n2.6.0", "2.6.0\n", "\t2.6.0"],
	);

	it("should accept a version with build metadata", ({ app }) => {
		assert.true(isValidVersion(app, "2.6.0+20261201.abcdef0"));
	});

	// Without versions in the milestone the setting of the package counts, by default ["^0.0.1-0"].
	each(
		"default minimumVersions - should accept the first release and its prereleases:",
		({ dataset: version, context }) => {
			context.milestone = {};

			assert.true(isValidVersion(context.app, version));
		},
		["0.0.1", "0.0.1-rc.9", "0.0.1-rc.10", "0.0.1-alpha.0"],
	);

	each(
		"default minimumVersions - should not accept a later release or its prereleases:",
		({ dataset: version, context }) => {
			context.milestone = {};

			assert.false(isValidVersion(context.app, version));
		},
		["0.0.2", "0.0.2-rc.1", "0.1.0", "1.0.0"],
	);

	it("should accept a prerelease inside a range everywhere but on mainnet", (context) => {
		assert.true(isValidVersion(context.app, "2.7.0-rc.1"));

		context.network.name = "mainnet";

		assert.false(isValidVersion(context.app, "2.7.0-rc.1"));
		assert.true(isValidVersion(context.app, "2.7.0"));
	});

	it("default minimumVersions - should accept the prereleases the range names on mainnet as well", (context) => {
		context.network.name = "mainnet";
		context.milestone = {};

		assert.true(isValidVersion(context.app, "0.0.1"));
		assert.true(isValidVersion(context.app, "0.0.1-rc.9"));
		assert.false(isValidVersion(context.app, "0.0.2-rc.1"));
	});
});
