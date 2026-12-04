import { Identifiers } from "@mainsail/constants";
import { Application, Providers } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { defaults } from "./defaults.js";
import { RoundStatistic } from "./round-statistic.js";

const MAX_TRACKED_PEERS = defaults.maxTrackedPeers;
const MAX_ENDPOINT_SAMPLES = 32;

describe<{
	statistic: RoundStatistic;
}>("RoundStatistic", ({ it, assert, beforeEach, clock }) => {
	const ping = (responseTime: number, success = true) => ({ responseTime, success });
	const emit = (responseTime: number, success = true) => ({ responseTime, success });

	const resolveStatistic = (configuration = defaults) => {
		const app = new Application();
		app.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue(new Providers.PluginConfiguration().from("", configuration))
			.whenTagged("plugin", "p2p-statistic");
		app.bind(Identifiers.P2P.Peer.Repository).toConstantValue({ getActivePeers: () => [{}, {}, {}] });
		app.bind(Identifiers.P2P.Peer.Disposer).toConstantValue({ bannedPeers: () => [{}, {}] });

		return app.resolve(RoundStatistic);
	};

	beforeEach((context) => {
		context.statistic = resolveStatistic();
	});

	it("should report the fastest and slowest response times and the average", ({ statistic }) => {
		for (const responseTime of [50, 10, 30, 20, 40]) {
			statistic.addPing("1.2.3.4", "getStatus", ping(responseTime));
		}

		const [endpoint] = statistic.getPingStatistics();

		assert.equal(endpoint.count, { emits: 5, peers: 1, success: 5 });
		assert.equal(endpoint.response.min, [10, 20, 30]);
		assert.equal(endpoint.response.max, [50, 40, 30]);
		assert.equal(endpoint.response.average, 30);
	});

	it("should count successes and failures per endpoint and peer", ({ statistic }) => {
		statistic.addPing("1.2.3.4", "getStatus", ping(10));
		statistic.addPing("1.2.3.4", "getStatus", ping(20, false));
		statistic.addPing("5.6.7.8", "getStatus", ping(30));

		const [endpoint] = statistic.getPingStatistics();
		assert.equal(endpoint.count, { emits: 3, peers: 2, success: 2 });

		const general = statistic.getGeneralStatistic();
		assert.equal(general.count.pingsSuccess, 2);
		assert.equal(general.count.pingsFailed, 1);
	});

	it("should keep the general counts exact past the peer cap", ({ statistic }) => {
		const total = MAX_TRACKED_PEERS + 500;
		for (let index = 0; index < total; index++) {
			statistic.addPing(`10.0.${Math.floor(index / 256)}.${index % 256}`, "getStatus", ping(10, index % 2 === 0));
		}

		const general = statistic.getGeneralStatistic();

		assert.equal(general.count.pingsSuccess + general.count.pingsFailed, total);
		assert.equal(general.count.pingsSuccess, Math.ceil(total / 2));
		// The endpoint breakdown is a single key, so it also stays exact.
		assert.equal(statistic.getPingStatistics()[0].count.emits, total);
	});

	it("should cap the number of tracked peers and report what it could not attribute", ({ statistic }) => {
		const total = MAX_TRACKED_PEERS + 500;
		for (let index = 0; index < total; index++) {
			statistic.addPing(`10.0.${Math.floor(index / 256)}.${index % 256}`, "getStatus", ping(10));
		}

		assert.equal(statistic.getPeerStatistics().length, MAX_TRACKED_PEERS);
		assert.equal(statistic.getGeneralStatistic().count.recordsUnattributed, 500);
	});

	it("should not report unattributed records while under the caps", ({ statistic }) => {
		statistic.addPing("1.2.3.4", "getStatus", ping(10));
		statistic.addEmit("1.2.3.4", "getBlocks", emit(10));

		assert.equal(statistic.getGeneralStatistic().count.recordsUnattributed, 0);
	});

	it("should retain a bounded number of samples per peer endpoint", ({ statistic }) => {
		for (let index = 0; index < 10_000; index++) {
			statistic.addPing("1.2.3.4", "getStatus", ping(index));
		}

		const [peer] = statistic.getPeerStatistics();

		assert.equal(peer.pings.count, 10_000);
		assert.equal(peer.pings.endpoints.length, 1);
		assert.equal(peer.pings.endpoints[0].responseTimes.length, MAX_ENDPOINT_SAMPLES);
		// The retained samples are the most recent ones, returned ascending.
		assert.equal(peer.pings.endpoints[0].responseTimes[MAX_ENDPOINT_SAMPLES - 1], 9999);
		// Extremes still come from the running totals, not from the samples.
		assert.equal(peer.pings.min, [0, 1, 2]);
		assert.equal(peer.pings.max, [9999, 9998, 9997]);
	});

	it("should order peer endpoints by their full request count", ({ statistic }) => {
		for (let index = 0; index < 100; index++) {
			statistic.addPing("1.2.3.4", "getStatus", ping(1));
		}
		for (let index = 0; index < 50; index++) {
			statistic.addPing("1.2.3.4", "getBlocks", ping(1));
		}

		const [peer] = statistic.getPeerStatistics();

		assert.equal(
			peer.pings.endpoints.map((endpoint) => endpoint.name),
			["getStatus", "getBlocks"],
		);
	});

	it("should report a peer we only sent to, or that only sent to us, with nothing on the other side", ({
		statistic,
	}) => {
		statistic.addEmit("1.2.3.4", "getBlocks", emit(10));
		statistic.addPing("5.6.7.8", "getStatus", ping(20));

		const peers = statistic.getPeerStatistics();
		const asked = peers.find((peer) => peer.ip === "1.2.3.4");
		const asking = peers.find((peer) => peer.ip === "5.6.7.8");

		assert.equal(peers.length, 2);
		assert.equal(asked?.emits.count, 1);
		assert.equal(asked?.pings.count, 0);
		assert.equal(asked?.pings.endpoints, []);
		assert.equal(asking?.pings.count, 1);
		assert.equal(asking?.emits.count, 0);
		assert.equal(asking?.emits.endpoints, []);
	});

	it("should keep emits and pings separate", ({ statistic }) => {
		statistic.addEmit("1.2.3.4", "getBlocks", emit(10));
		statistic.addPing("1.2.3.4", "getStatus", ping(20));

		assert.equal(
			statistic.getEmitStatistics().map((endpoint) => endpoint.endpoint),
			["getBlocks"],
		);
		assert.equal(
			statistic.getPingStatistics().map((endpoint) => endpoint.endpoint),
			["getStatus"],
		);

		const [peer] = statistic.getPeerStatistics();
		assert.equal(peer.emits.count, 1);
		assert.equal(peer.pings.count, 1);
	});

	it("should cap the peers reported as added, removed and banned", ({ statistic }) => {
		for (let index = 0; index < MAX_TRACKED_PEERS + 100; index++) {
			const ip = `10.0.${Math.floor(index / 256)}.${index % 256}`;
			statistic.peerAdded(ip);
			statistic.peerRemoved(ip);
			statistic.peerBanned(`11.0.${Math.floor(index / 256)}.${index % 256}`);
		}

		const { peers } = statistic.getGeneralStatistic();

		assert.equal(peers.added.length, MAX_TRACKED_PEERS);
		assert.equal(peers.removed.length, MAX_TRACKED_PEERS);
		assert.equal(peers.banned.length, MAX_TRACKED_PEERS);
	});

	it("should report the peers left out once the lists are full", ({ statistic }) => {
		for (let index = 0; index < MAX_TRACKED_PEERS + 100; index++) {
			statistic.peerAdded(`10.0.${Math.floor(index / 256)}.${index % 256}`);
		}

		const { count, peers } = statistic.getGeneralStatistic();

		assert.equal(peers.added.length, MAX_TRACKED_PEERS);
		assert.equal(count.peersDropped, 100);
	});

	it("should not report dropped peers while under the cap", ({ statistic }) => {
		statistic.peerAdded("1.2.3.4");
		statistic.peerBanned("5.6.7.8");

		assert.equal(statistic.getGeneralStatistic().count.peersDropped, 0);
	});

	it("should track the number of peers configured by maxTrackedPeers", () => {
		const statistic = resolveStatistic({ ...defaults, maxTrackedPeers: 2 });

		for (const ip of ["1.1.1.1", "2.2.2.2", "3.3.3.3"]) {
			statistic.addPing(ip, "getStatus", ping(10));
			statistic.peerAdded(ip);
		}

		const { count, peers } = statistic.getGeneralStatistic();

		// The totals stay exact; only the per-peer views follow the cap.
		assert.equal(statistic.getPingStatistics()[0].count.emits, 3);
		assert.equal(statistic.getPeerStatistics().length, 2);
		assert.equal(peers.added.length, 2);
		assert.equal(count.recordsUnattributed, 1);
		assert.equal(count.peersDropped, 1);
	});

	it("should not report a banned peer as removed", ({ statistic }) => {
		statistic.peerRemoved("1.2.3.4");
		statistic.peerBanned("1.2.3.4");

		const { peers } = statistic.getGeneralStatistic();

		assert.equal(peers.removed, []);
		assert.equal(peers.banned, ["1.2.3.4"]);
	});

	it("should not report a banned peer as removed once the banned set is saturated", ({ statistic }) => {
		for (let index = 0; index < MAX_TRACKED_PEERS; index++) {
			statistic.peerBanned(`10.0.${Math.floor(index / 256)}.${index % 256}`);
		}

		statistic.peerBanned("1.2.3.4");
		statistic.peerRemoved("1.2.3.4");

		const { peers } = statistic.getGeneralStatistic();

		assert.equal(peers.removed, []);
	});

	it("should count the active peers at the start and the banned addresses at the end of the round", ({
		statistic,
	}) => {
		statistic.start();
		statistic.stop();

		const { count } = statistic.getGeneralStatistic();

		assert.equal(count.peersTotal, 3);
		assert.equal(count.peersBanned, 2);
	});

	it("should report the time passed so far for a running round and the full time once it is stopped", ({
		statistic,
	}) => {
		const fakeTimers = clock({ toFake: ["performance"] });

		assert.equal(statistic.getGeneralStatistic().duration, 0);

		statistic.start();
		fakeTimers.tick(1500);
		assert.equal(statistic.getGeneralStatistic().duration, 1500);

		fakeTimers.tick(1000);
		statistic.stop();
		fakeTimers.tick(4000);
		assert.equal(statistic.getGeneralStatistic().duration, 2500);
	});
});
