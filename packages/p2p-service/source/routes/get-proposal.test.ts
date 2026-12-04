import { Identifiers, Units } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { Codecs } from "../codecs/index.js";
import { Schemas } from "../schemas/index.js";
import { GetProposal, GetProposalRoute } from "./get-proposal.js";

describe<{
	route: GetProposalRoute;
	consensus: any;
	roundState: any;
	requested: number[][];
}>("GetProposalRoute", ({ it, assert, beforeEach }) => {
	const connection = { remoteAddress: "178.165.55.1" } as any;
	const serialized = Buffer.from("proposal");

	const query = (overrides: object = {}) => ({
		headers: {} as any,
		query: { blockNumber: 7, round: 1, ...overrides },
	});

	beforeEach((context) => {
		context.requested = [];
		context.consensus = { getBlockNumber: () => 7, getRound: () => 1 };
		context.roundState = { getProposal: () => ({ serialized }) };

		const app = new Application();
		app.bind(Identifiers.Consensus.Service).toConstantValue(context.consensus);
		app.bind(Identifiers.Consensus.RoundStateRepository).toConstantValue({
			getRoundState: (blockNumber: number, round: number) => {
				context.requested.push([blockNumber, round]);
				return context.roundState;
			},
		});

		context.route = app.resolve(GetProposalRoute);
	});

	it("should be the route its definition describes", ({ route }) => {
		assert.equal(route.path, "getProposal");
		assert.is(route.codec, Codecs.getProposal);
		assert.is(route.schema, Schemas.getProposal);
		assert.equal(route.maxPayload, { request: Units.KILOBYTE, response: 3 * Units.MEGABYTE });
		assert.equal(route.maxConcurrentRequests, 2);
		assert.equal(route.maxQueuedRequests, 1);
		assert.equal(GetProposal.path, route.path);
	});

	it("should answer with the proposal of the round", async ({ route, requested }) => {
		const response = await route.handle(connection, query());

		assert.is(response.proposal, serialized);
		assert.equal(requested, [[7, 1]]);
	});

	it("should answer with the proposal of a round we have left behind", async ({ route, requested }) => {
		const response = await route.handle(connection, query({ round: 0 }));

		assert.is(response.proposal, serialized);
		assert.equal(requested, [[7, 0]]);
	});

	it("should answer with an empty proposal while the round has none", async ({ route, roundState }) => {
		roundState.getProposal = () => undefined;

		assert.equal(await route.handle(connection, query()), { proposal: Buffer.alloc(0) });
	});

	it("should answer with an empty proposal for a round we have not reached", async ({ route, requested }) => {
		assert.equal(await route.handle(connection, query({ round: 2 })), { proposal: Buffer.alloc(0) });
		assert.equal(requested, []);
	});

	it("should answer with an empty proposal for another block number", async ({ route, requested }) => {
		assert.equal(await route.handle(connection, query({ blockNumber: 6 })), { proposal: Buffer.alloc(0) });
		assert.equal(await route.handle(connection, query({ blockNumber: 8 })), { proposal: Buffer.alloc(0) });
		assert.equal(requested, []);
	});
});
