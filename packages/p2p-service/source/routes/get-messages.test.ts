import { Identifiers, Units } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { Codecs } from "../codecs/index.js";
import { Schemas } from "../schemas/index.js";
import { GetMessages, GetMessagesRoute } from "./get-messages.js";

const vote = (validatorIndex: number, type: string) => ({
	serialized: Buffer.from(`${type}-${validatorIndex}`),
	validatorIndex,
});

describe<{
	route: GetMessagesRoute;
	consensus: any;
	requested: number[][];
}>("GetMessagesRoute", ({ it, assert, beforeEach }) => {
	const connection = { remoteAddress: "178.165.55.1" } as any;

	const query = (overrides: object = {}) => ({
		headers: {} as any,
		query: {
			blockNumber: 7,
			round: 1,
			validatorsSignedPrecommit: [false, false, false],
			validatorsSignedPrevote: [false, false, false],
			...overrides,
		},
	});

	beforeEach((context) => {
		context.requested = [];
		context.consensus = { getBlockNumber: () => 7, getRound: () => 1 };

		const app = new Application();
		app.bind(Identifiers.Consensus.Service).toConstantValue(context.consensus);
		app.bind(Identifiers.Consensus.RoundStateRepository).toConstantValue({
			getRoundState: (blockNumber: number, round: number) => {
				context.requested.push([blockNumber, round]);

				return {
					getPrecommits: () => [vote(0, "precommit"), vote(2, "precommit")],
					getPrevotes: () => [vote(0, "prevote"), vote(1, "prevote"), vote(2, "prevote")],
				};
			},
		});

		context.route = app.resolve(GetMessagesRoute);
	});

	it("should be the route its definition describes", ({ route }) => {
		assert.equal(route.path, "getMessages");
		assert.is(route.codec, Codecs.getMessages);
		assert.is(route.schema, Schemas.getMessages);
		assert.equal(route.maxPayload, { request: Units.KILOBYTE, response: 256 * Units.KILOBYTE });
		assert.equal(route.maxConcurrentRequests, 2);
		assert.equal(route.maxQueuedRequests, 1);
		assert.equal(GetMessages.path, route.path);
	});

	it("should answer with every vote of the round to a peer that has none", async ({ route, requested }) => {
		const response = await route.handle(connection, query());

		assert.equal(response, {
			precommits: [Buffer.from("precommit-0"), Buffer.from("precommit-2")],
			prevotes: [Buffer.from("prevote-0"), Buffer.from("prevote-1"), Buffer.from("prevote-2")],
		});
		assert.equal(requested, [[7, 1]]);
	});

	it("should leave out the votes the peer says it has", async ({ route }) => {
		const response = await route.handle(
			connection,
			query({ validatorsSignedPrecommit: [true, false, false], validatorsSignedPrevote: [false, true, true] }),
		);

		assert.equal(response, {
			precommits: [Buffer.from("precommit-2")],
			prevotes: [Buffer.from("prevote-0")],
		});
	});

	it("should answer for a round we have left behind", async ({ route, requested }) => {
		const response = await route.handle(connection, query({ round: 0 }));

		assert.equal(response.prevotes.length, 3);
		assert.equal(requested, [[7, 0]]);
	});

	it("should answer with nothing for a round we have not reached", async ({ route, requested }) => {
		assert.equal(await route.handle(connection, query({ round: 2 })), { precommits: [], prevotes: [] });
		assert.equal(requested, []);
	});

	it("should answer with nothing for another block number", async ({ route, requested }) => {
		assert.equal(await route.handle(connection, query({ blockNumber: 6 })), { precommits: [], prevotes: [] });
		assert.equal(await route.handle(connection, query({ blockNumber: 8 })), { precommits: [], prevotes: [] });
		assert.equal(requested, []);
	});
});
