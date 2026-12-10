import { Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { Logger } from "./logger.js";

const LEVELS = ["alert", "error", "warn", "notice", "info", "debug"] as const;

describe<{
	logger: Logger;
	logged: string[];
	settings: { enabled: boolean };
}>("Logger", ({ it, assert, beforeEach }) => {
	beforeEach((context) => {
		context.logged = [];
		context.settings = { enabled: true };

		const applicationLogger: Record<string, (message: string, loggerContext?: string) => void> = {};
		for (const level of LEVELS) {
			applicationLogger[level] = (message, loggerContext) =>
				context.logged.push(`${level}: ${message} [${loggerContext}]`);
		}

		const app = new Application();
		app.bind(Identifiers.Services.Log.Service).toConstantValue(applicationLogger);
		app.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue({ getRequired: () => context.settings.enabled })
			.whenTagged("plugin", "p2p-websocket");

		context.logger = app.resolve(Logger);
	});

	it("should forward every level to the application logger while enabled", ({ logger, logged }) => {
		for (const level of LEVELS) {
			logger[level](`a ${level} message`, "p2p");
		}

		assert.equal(
			logged,
			LEVELS.map((level) => `${level}: a ${level} message [p2p]`),
		);
	});

	it("should drop every level while disabled", ({ logger, logged, settings }) => {
		settings.enabled = false;

		for (const level of LEVELS) {
			logger[level](`a ${level} message`, "p2p");
		}

		assert.equal(logged, []);
	});

	it("should read the setting on every call", ({ logger, logged, settings }) => {
		settings.enabled = false;
		logger.debug("dropped");

		settings.enabled = true;
		logger.debug("kept", "p2p");

		assert.equal(logged, ["debug: kept [p2p]"]);
	});

	it("should have nothing to suppress and nothing to dispose", async ({ logger, logged }) => {
		logger.suppressConsoleOutput();
		await logger.dispose();

		assert.equal(logged, []);
	});
});
