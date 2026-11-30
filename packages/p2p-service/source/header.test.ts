import { Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { Header } from "./header.js";

describe<{
	app: Application;
	header: Header;
	consensus: any;
	roundState: any;
	requested: number[][];
}>("Header", ({ it, assert, beforeEach }) => {
	const proposal = { blockHeader: { hash: "a".repeat(64) } };

	beforeEach((context) => {
		context.requested = [];
		context.consensus = { getBlockNumber: () => 7, getRound: () => 2, getStep: () => 1 };
		context.roundState = {
			getProposal: () => proposal,
			getValidatorsSignedPrecommit: () => [false, true],
			getValidatorsSignedPrevote: () => [true, true],
		};

		context.app = new Application();
		context.app.bind(Identifiers.Consensus.Service).toConstantValue(context.consensus);
		context.app.bind(Identifiers.Consensus.RoundStateRepository).toConstantValue({
			getRoundState: (blockNumber: number, round: number) => {
				context.requested.push([blockNumber, round]);
				return context.roundState;
			},
		});

		context.header = context.app.resolve(Header);
	});

	it("should describe where the consensus stands and what the round has collected", ({ header, requested }) => {
		assert.equal(header.blockNumber, 7);
		assert.equal(header.round, 2);
		assert.equal(header.step, 1);
		assert.equal(header.validatorsSignedPrevote, [true, true]);
		assert.equal(header.validatorsSignedPrecommit, [false, true]);
		assert.is(header.proposal, proposal);
		// The state of the round the consensus is in.
		assert.equal(requested, [[7, 2]]);
	});

	it("should stay as it was made when the consensus moves on", ({ header, consensus }) => {
		consensus.getBlockNumber = () => 8;
		consensus.getRound = () => 0;

		assert.equal(header.blockNumber, 7);
		assert.equal(header.round, 2);
	});

	it("#toData - should name the proposed block by its hash", ({ header }) => {
		assert.equal(header.toData(), {
			blockNumber: 7,
			proposedBlockHash: "a".repeat(64),
			round: 2,
			step: 1,
			validatorsSignedPrecommit: [false, true],
			validatorsSignedPrevote: [true, true],
		});
	});

	it("#toData - should name no block while the round has no proposal", ({ app, roundState }) => {
		roundState.getProposal = () => undefined;

		const data = app.resolve(Header).toData();

		assert.undefined(data.proposedBlockHash);
		assert.equal(data.blockNumber, 7);
	});
});
