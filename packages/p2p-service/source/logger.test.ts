import { EnvironmentVariables, Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { Logger } from "./logger.js";

const LEVELS = ["alert", "error", "warn", "notice", "info", "debug"] as const;

describe<{
	logger: Logger;
	logged: string[];
	previous: string | undefined;
}>("Logger", ({ it, assert, beforeEach, afterEach }) => {
	beforeEach((context) => {
		context.previous = process.env[EnvironmentVariables.MAINSAIL_P2P_PEER_LOG_EXTRA];
		delete process.env[EnvironmentVariables.MAINSAIL_P2P_PEER_LOG_EXTRA];
		context.logged = [];

		const applicationLogger: Record<string, (message: string, loggerContext?: string) => void> = {};
		for (const level of LEVELS) {
			applicationLogger[level] = (message, loggerContext) =>
				context.logged.push(`${level}: ${message} [${loggerContext}]`);
		}

		const app = new Application();
		app.bind(Identifiers.Services.Log.Service).toConstantValue(applicationLogger);

		context.logger = app.resolve(Logger);
	});

	afterEach(({ previous }) => {
		if (previous === undefined) {
			delete process.env[EnvironmentVariables.MAINSAIL_P2P_PEER_LOG_EXTRA];
		} else {
			process.env[EnvironmentVariables.MAINSAIL_P2P_PEER_LOG_EXTRA] = previous;
		}
	});

	it("should forward every level to the application logger", ({ logger, logged }) => {
		for (const level of LEVELS) {
			logger[level](`a ${level} message`, "p2p");
		}

		assert.equal(
			logged,
			LEVELS.map((level) => `${level}: a ${level} message [p2p]`),
		);
	});

	it("should drop the extra messages unless they are asked for", ({ logger, logged }) => {
		logger.warnExtra("a warning", "p2p");
		logger.debugExtra("a detail", "p2p");

		process.env[EnvironmentVariables.MAINSAIL_P2P_PEER_LOG_EXTRA] = "false";
		logger.warnExtra("a warning", "p2p");
		logger.debugExtra("a detail", "p2p");

		assert.equal(logged, []);
	});

	it("should log the extra messages at their level when they are asked for", ({ logger, logged }) => {
		process.env[EnvironmentVariables.MAINSAIL_P2P_PEER_LOG_EXTRA] = "true";

		logger.warnExtra("a warning", "p2p");
		logger.debugExtra("a detail", "p2p");

		assert.equal(logged, ["warn: a warning [p2p]", "debug: a detail [p2p]"]);
	});
});
