import { Enums } from "@mainsail/constants";
import { describe } from "@mainsail/test-runner";

import { constants } from "../constants.js";
import { Heartbeat } from "./heartbeat.js";

type Probe = { heartbeat: Heartbeat; pings: number; failures: string[] };

// Lets the look at the socket that follows an expired timer happen.
const settle = async (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const make = (direction: Enums.P2P.Direction): Probe => {
	const probe: Probe = { failures: [], heartbeat: undefined as unknown as Heartbeat, pings: 0 };
	probe.heartbeat = new Heartbeat({
		direction,
		fail: (error) => probe.failures.push(`${error.reason}: ${error.message}`),
		ping: () => probe.pings++,
	});

	return probe;
};

describe<{
	dialer: Probe;
	acceptor: Probe;
	fakeTimers: any;
}>("Heartbeat", ({ it, assert, beforeEach, afterEach, clock }) => {
	beforeEach((context) => {
		context.fakeTimers = clock({
			now: 1_000_000,
			toFake: ["Date", "performance", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
		});
		context.dialer = make(Enums.P2P.Direction.Outbound);
		context.acceptor = make(Enums.P2P.Direction.Inbound);
	});

	afterEach(({ dialer, acceptor }) => {
		dialer.heartbeat.stop();
		acceptor.heartbeat.stop();
	});

	it("dialer - should ping every interval while the pongs keep coming", ({ dialer, fakeTimers }) => {
		dialer.heartbeat.start();

		for (let round = 1; round <= 3; round++) {
			fakeTimers.tick(constants.HEARTBEAT_INTERVAL);
			assert.equal(dialer.pings, round);
			dialer.heartbeat.onPong();
		}

		assert.equal(dialer.failures, []);
	});

	it("dialer - should keep pinging on the beat and fail once the oldest ping waited the timeout", ({
		dialer,
		fakeTimers,
	}) => {
		dialer.heartbeat.start();

		fakeTimers.tick(constants.HEARTBEAT_INTERVAL);
		assert.equal(dialer.pings, 1);

		// Unanswered, but not for long enough yet: the next ping still goes out.
		fakeTimers.tick(constants.HEARTBEAT_TIMEOUT - constants.HEARTBEAT_INTERVAL);
		assert.equal(dialer.pings, 2);
		assert.equal(dialer.failures, []);

		fakeTimers.tick(constants.HEARTBEAT_INTERVAL);
		assert.equal(dialer.failures, [`${Enums.P2P.CloseReason.HeartbeatTimeout}: Peer did not answer the heartbeat`]);

		// It stopped itself.
		fakeTimers.tick(constants.HEARTBEAT_INTERVAL * 3);
		assert.equal(dialer.pings, 2);
		assert.equal(dialer.failures.length, 1);
	});

	it("dialer - should accept the pongs of a ping read late, after a stall, in order", ({ dialer, fakeTimers }) => {
		dialer.heartbeat.start();

		// Two pings went out before their pongs were read; both pongs are then expected, a third is not.
		fakeTimers.tick(constants.HEARTBEAT_INTERVAL * 2);
		assert.equal(dialer.pings, 2);
		dialer.heartbeat.onPong();
		dialer.heartbeat.onPong();
		assert.equal(dialer.failures, []);

		dialer.heartbeat.onPong();
		assert.equal(dialer.failures, [`${Enums.P2P.CloseReason.ProtocolError}: Unexpected pong`]);
	});

	it("dialer - should fail on a pong nobody asked for and ignore everything after", ({ dialer, fakeTimers }) => {
		dialer.heartbeat.start();

		dialer.heartbeat.onPong();
		assert.equal(dialer.failures, [`${Enums.P2P.CloseReason.ProtocolError}: Unexpected pong`]);

		dialer.heartbeat.onPong();
		dialer.heartbeat.onPing();
		fakeTimers.tick(constants.HEARTBEAT_INTERVAL * 2);
		assert.equal(dialer.failures.length, 1);
		assert.equal(dialer.pings, 0);
	});

	it("dialer - should fail on a second pong to one ping and on a ping", ({ fakeTimers }) => {
		const doublePong = make(Enums.P2P.Direction.Outbound);
		doublePong.heartbeat.start();
		fakeTimers.tick(constants.HEARTBEAT_INTERVAL);
		doublePong.heartbeat.onPong();
		doublePong.heartbeat.onPong();
		assert.equal(doublePong.failures, [`${Enums.P2P.CloseReason.ProtocolError}: Unexpected pong`]);

		const pinged = make(Enums.P2P.Direction.Outbound);
		pinged.heartbeat.start();
		pinged.heartbeat.onPing();
		assert.equal(pinged.failures, [`${Enums.P2P.CloseReason.ProtocolError}: Unexpected ping`]);
	});

	it("acceptor - should never ping and should accept pings that keep coming in time", ({ acceptor, fakeTimers }) => {
		acceptor.heartbeat.start();

		for (let round = 0; round < 3; round++) {
			fakeTimers.tick(constants.HEARTBEAT_INTERVAL);
			acceptor.heartbeat.onPing();
		}

		assert.equal(acceptor.pings, 0);
		assert.equal(acceptor.failures, []);
	});

	it("acceptor - should fail when no ping arrives within the timeout", async ({ acceptor, fakeTimers }) => {
		acceptor.heartbeat.start();

		fakeTimers.tick(constants.HEARTBEAT_TIMEOUT - 1);
		await settle();
		assert.equal(acceptor.failures, []);

		fakeTimers.tick(1);
		await settle();
		assert.equal(acceptor.failures, [`${Enums.P2P.CloseReason.HeartbeatTimeout}: Peer stopped sending heartbeats`]);
	});

	it("acceptor - should accept a ping that is read only after the timer ran, as after a stall of the loop", async ({
		acceptor,
		fakeTimers,
	}) => {
		acceptor.heartbeat.start();

		// The ping was waiting in the socket while the loop was blocked; the timer runs first.
		fakeTimers.tick(constants.HEARTBEAT_TIMEOUT);
		acceptor.heartbeat.onPing();
		await settle();
		assert.equal(acceptor.failures, []);

		// From that ping on the peer has the timeout again.
		fakeTimers.tick(constants.HEARTBEAT_TIMEOUT);
		await settle();
		assert.equal(acceptor.failures, [`${Enums.P2P.CloseReason.HeartbeatTimeout}: Peer stopped sending heartbeats`]);
	});

	it("acceptor - should not fail a heartbeat that is stopped right after its timer ran", async ({
		acceptor,
		fakeTimers,
	}) => {
		acceptor.heartbeat.start();

		fakeTimers.tick(constants.HEARTBEAT_TIMEOUT);
		acceptor.heartbeat.stop();
		await settle();

		assert.equal(acceptor.failures, []);
	});

	it("acceptor - should accept pings bunched up by a retransmit but fail a flood", ({ acceptor, fakeTimers }) => {
		acceptor.heartbeat.start();

		// Two pings back to back, as after a retransmit: fine.
		fakeTimers.tick(constants.HEARTBEAT_INTERVAL);
		acceptor.heartbeat.onPing();
		acceptor.heartbeat.onPing();
		assert.equal(acceptor.failures, []);

		// One more than the window allows: a flood.
		for (let index = 2; index < constants.HEARTBEAT_MAX_PINGS; index++) {
			fakeTimers.tick(100);
			acceptor.heartbeat.onPing();
		}
		assert.equal(acceptor.failures, []);

		fakeTimers.tick(100);
		acceptor.heartbeat.onPing();
		assert.equal(acceptor.failures, [`${Enums.P2P.CloseReason.ProtocolError}: Too many pings`]);
	});

	it("acceptor - should forget pings older than the timeout window", ({ acceptor, fakeTimers }) => {
		acceptor.heartbeat.start();

		for (let index = 0; index < constants.HEARTBEAT_MAX_PINGS; index++) {
			fakeTimers.tick(constants.HEARTBEAT_INTERVAL);
			acceptor.heartbeat.onPing();
		}

		// Only the pings of the last window count, so a dialer on the beat never trips the limit.
		fakeTimers.tick(constants.HEARTBEAT_INTERVAL);
		acceptor.heartbeat.onPing();
		assert.equal(acceptor.failures, []);
	});

	it("acceptor - should count the pings of a dialer on the beat the same after the time of day is set back", ({
		acceptor,
		fakeTimers,
	}) => {
		acceptor.heartbeat.start();

		for (let index = 0; index < constants.HEARTBEAT_MAX_PINGS; index++) {
			fakeTimers.tick(constants.HEARTBEAT_INTERVAL);
			acceptor.heartbeat.onPing();
		}

		// By the time of day every ping from here on would be older than the ones before it.
		fakeTimers.setSystemTime(Date.now() - 60_000);

		for (let index = 0; index < constants.HEARTBEAT_MAX_PINGS; index++) {
			fakeTimers.tick(constants.HEARTBEAT_INTERVAL);
			acceptor.heartbeat.onPing();
		}

		assert.equal(acceptor.failures, []);
	});

	it("dialer - should give a ping its full timeout after the time of day is set forward", ({
		dialer,
		fakeTimers,
	}) => {
		dialer.heartbeat.start();
		fakeTimers.tick(constants.HEARTBEAT_INTERVAL);
		assert.equal(dialer.pings, 1);

		// By the time of day the ping would have waited a minute already.
		fakeTimers.setSystemTime(Date.now() + 60_000);
		fakeTimers.tick(constants.HEARTBEAT_INTERVAL);

		assert.equal(dialer.failures, []);
		assert.equal(dialer.pings, 2);
	});

	it("acceptor - should fail on a pong", ({ acceptor }) => {
		acceptor.heartbeat.start();

		acceptor.heartbeat.onPong();

		assert.equal(acceptor.failures, [`${Enums.P2P.CloseReason.ProtocolError}: Unexpected pong`]);
	});
});
