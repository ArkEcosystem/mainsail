import type { Contracts } from "@mainsail/contracts";

import { Identifiers } from "@mainsail/constants";
import { Application, Providers } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { defaults } from "./defaults.js";
import { Logger } from "./logger.js";

describe<{
	app: Application;
	messages: string[];
	statisticLogger: Logger;
}>("Logger", ({ it, assert, beforeEach }) => {
	const roundStatistic = (count: Partial<Contracts.P2PStatistic.GeneralStatistic["count"]>) =>
		({
			getGeneralStatistic: (): Contracts.P2PStatistic.GeneralStatistic => ({
				count: {
					emitsFailed: 0,
					emitsSuccess: 0,
					peersBanned: 0,
					peersDropped: 0,
					peersRound: 0,
					peersTotal: 0,
					pingsFailed: 0,
					pingsSuccess: 0,
					recordsUnattributed: 0,
					...count,
				},
				duration: 0,
				peers: { added: [], banned: [], removed: [] },
				response: { average: 0 },
			}),
		}) as unknown as Contracts.P2PStatistic.RoundStatistic;

	beforeEach((context) => {
		context.messages = [];

		context.app = new Application();
		context.app
			.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue(new Providers.PluginConfiguration().from("", defaults))
			.whenTagged("plugin", "p2p-statistic");
		context.app.bind(Identifiers.Services.Log.Service).toConstantValue({
			info: (message: string) => context.messages.push(message),
		});

		context.statisticLogger = context.app.resolve(Logger);
	});

	it("should report unattributed records without discounting them from the totals", ({
		messages,
		statisticLogger,
	}) => {
		statisticLogger.log(roundStatistic({ pingsSuccess: 1000, recordsUnattributed: 500 }));

		// The 500 are missing from the per-peer breakdown only; they are still counted as pings.
		assert.true(messages[0].includes("pings=1000/1000"));
		assert.true(messages[0].includes("unattributed=500"));
	});

	it("should omit the unattributed count when everything was attributed", ({ messages, statisticLogger }) => {
		statisticLogger.log(roundStatistic({ pingsSuccess: 1000 }));

		assert.false(messages[0].includes("unattributed="));
	});

	// What is logged grows with the verbosity setting: 0 one line, 1 also the endpoints, 2 also the peers,
	// 3 also the response times of every peer and endpoint.
	const detailedRoundStatistic = (): Contracts.P2PStatistic.RoundStatistic =>
		({
			getEmitStatistics: (): Contracts.P2PStatistic.EndpointStatistic[] => [
				{
					count: { emits: 12, peers: 3, success: 11 },
					endpoint: "postMessage",
					response: { average: 14, max: [40, 31], min: [2, 3] },
				},
				{
					count: { emits: 2, peers: 1, success: 2 },
					endpoint: "getBlocks",
					response: { average: 120, max: [150], min: [90] },
				},
			],
			getGeneralStatistic: (): Contracts.P2PStatistic.GeneralStatistic => ({
				count: {
					emitsFailed: 1,
					emitsSuccess: 13,
					peersBanned: 1,
					peersDropped: 0,
					peersRound: 2,
					peersTotal: 5,
					pingsFailed: 0,
					pingsSuccess: 7,
					recordsUnattributed: 0,
				},
				duration: 8000,
				peers: { added: ["1.1.1.1"], banned: ["3.3.3.3"], removed: ["2.2.2.2"] },
				response: { average: 21 },
			}),
			getPeerStatistics: (): Contracts.P2PStatistic.PeerStatistic[] => [
				{
					emits: {
						average: 14,
						count: 12,
						endpoints: [{ name: "postMessage", responseTimes: [2, 3, 40] }],
						max: [40],
						min: [2],
						success: 11,
					},
					ip: "1.1.1.1",
					pings: {
						average: 5,
						count: 7,
						endpoints: [{ name: "getStatus", responseTimes: [4, 6] }],
						max: [6],
						min: [4],
						success: 7,
					},
				},
			],
			getPingStatistics: (): Contracts.P2PStatistic.EndpointStatistic[] => [
				{
					count: { emits: 7, peers: 2, success: 7 },
					endpoint: "getStatus",
					response: { average: 5, max: [6], min: [4] },
				},
			],
		}) as unknown as Contracts.P2PStatistic.RoundStatistic;

	const logWithVerbosity = (verbosity: number, roundStatistic = detailedRoundStatistic()): string[] => {
		const messages: string[] = [];

		const app = new Application();
		app.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue(new Providers.PluginConfiguration().from("", { ...defaults, verbosity }))
			.whenTagged("plugin", "p2p-statistic");
		app.bind(Identifiers.Services.Log.Service).toConstantValue({
			info: (message: string) => messages.push(message),
		});

		app.resolve(Logger).log(roundStatistic);

		return messages;
	};

	it("verbosity 0 - should log the one line of the round", () => {
		const messages = logWithVerbosity(0);

		assert.equal(messages, [
			"Round statistic: duration=8000 ms peers=2/5 (+1/-1) ban=1/1 emits=13/14 pings=7/7 average=21 ms",
		]);
	});

	it("verbosity 1 - should also log the endpoints of the requests we sent and of those sent to us", () => {
		const messages = logWithVerbosity(1);

		assert.equal(messages.length, 3);
		assert.equal(
			messages[1],
			[
				"Emit statistics by endpoint:",
				"name        peers rate  average min[] max[]  ",
				"postMessage 3     11/12 14      [2,3] [40,31]",
				"getBlocks   1     2/2   120     [90]  [150]  ",
			].join("\n"),
		);
		assert.equal(
			messages[2],
			[
				"Ping statistics by endpoint:",
				"name      peers rate average min[] max[]",
				"getStatus 2     7/7  5       [4]   [6]  ",
			].join("\n"),
		);
	});

	it("verbosity 1 - should leave out a table without endpoints", () => {
		const messages = logWithVerbosity(1, {
			...detailedRoundStatistic(),
			getEmitStatistics: () => [],
			getPingStatistics: () => [],
		} as unknown as Contracts.P2PStatistic.RoundStatistic);

		// Only the line of the round.
		assert.equal(messages.length, 1);
	});

	it("verbosity 2 - should also log the peers that came, went and were banned, and a line per peer", () => {
		const messages = logWithVerbosity(2);

		assert.equal(messages.length, 4);
		assert.equal(
			messages[3],
			[
				"Statistics by peer:",
				"Added: 1.1.1.1",
				"Removed: 2.2.2.2",
				"Banned: 3.3.3.3",
				"ip      emits average min max  pings average min max",
				"1.1.1.1 11/12 14      [2] [40] 7/7   5       [4] [6]",
			].join("\n"),
		);
	});

	it("verbosity 3 - should also log the response times of every endpoint of a peer", () => {
		const messages = logWithVerbosity(3);

		assert.equal(messages.length, 4);
		assert.equal(
			messages[3],
			[
				"Statistics by peer:",
				"Added: 1.1.1.1",
				"Removed: 2.2.2.2",
				"Banned: 3.3.3.3",
				"ip      emits average min max  pings average min max",
				"1.1.1.1 11/12 14      [2] [40] 7/7   5       [4] [6]",
				"E: postMessage:   [2,3,40]",
				"",
				"P: getStatus:     [4,6]",
				"",
			].join("\n"),
		);
	});
});
