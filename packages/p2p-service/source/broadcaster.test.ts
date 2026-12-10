import { Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { Broadcaster } from "./broadcaster.js";

describe<{
	broadcaster: Broadcaster;
	repository: any;
	settings: { maxPeersBroadcast: number };
	posted: { method: string; ip: string; payload: Buffer }[];
}>("Broadcaster", ({ it, assert, beforeEach }) => {
	const makePeers = (count: number) =>
		Array.from({ length: count }, (_, index) => ({ ip: `178.165.55.${index + 1}` }));

	beforeEach((context) => {
		context.posted = [];
		context.settings = { maxPeersBroadcast: 4 };
		context.repository = { getActivePeers: () => makePeers(10) };

		const app = new Application();
		app.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue({ getRequired: () => context.settings.maxPeersBroadcast })
			.whenTagged("plugin", "p2p-service");
		app.bind(Identifiers.P2P.Peer.Repository).toConstantValue(context.repository);
		app.bind(Identifiers.P2P.Peer.Communicator).toConstantValue({
			postMessage: async (peer: { ip: string }, payload: Buffer) =>
				void context.posted.push({ ip: peer.ip, method: "postMessage", payload }),
			postProposal: async (peer: { ip: string }, payload: Buffer) =>
				void context.posted.push({ ip: peer.ip, method: "postProposal", payload }),
		});

		context.broadcaster = app.resolve(Broadcaster);
	});

	it("#broadcastProposal - should post the serialized proposal to as many active peers as configured", async ({
		broadcaster,
		posted,
	}) => {
		const serialized = Buffer.from("proposal");

		await broadcaster.broadcastProposal({ serialized } as any);

		assert.equal(posted.length, 4);
		assert.equal(new Set(posted.map(({ ip }) => ip)).size, 4);
		for (const { method, payload } of posted) {
			assert.equal(method, "postProposal");
			assert.is(payload, serialized);
		}
	});

	it("#broadcastMessage - should post the serialized message to as many active peers as configured", async ({
		broadcaster,
		posted,
	}) => {
		const serialized = Buffer.from("message");

		await broadcaster.broadcastMessage({ serialized } as any);

		assert.equal(posted.length, 4);
		assert.equal(new Set(posted.map(({ ip }) => ip)).size, 4);
		for (const { method, payload } of posted) {
			assert.equal(method, "postMessage");
			assert.is(payload, serialized);
		}
	});

	it("should post to every active peer while there are fewer than configured", async ({
		broadcaster,
		repository,
		posted,
	}) => {
		repository.getActivePeers = () => makePeers(2);

		await broadcaster.broadcastMessage({ serialized: Buffer.alloc(1) } as any);

		assert.equal(posted.map(({ ip }) => ip).sort(), ["178.165.55.1", "178.165.55.2"]);
	});

	it("should post to nobody without active peers", async ({ broadcaster, repository, posted }) => {
		repository.getActivePeers = () => [];

		await broadcaster.broadcastProposal({ serialized: Buffer.alloc(1) } as any);

		assert.equal(posted, []);
	});

	it("should not always pick the same peers", async ({ broadcaster, posted }) => {
		for (let round = 0; round < 20; round++) {
			await broadcaster.broadcastMessage({ serialized: Buffer.alloc(1) } as any);
		}

		// 20 picks of 4 out of 10: all ten are reached unless the choice is fixed.
		assert.gt(new Set(posted.map(({ ip }) => ip)).size, 4);
	});
});
