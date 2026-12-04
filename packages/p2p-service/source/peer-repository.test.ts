import { Events, Identifiers } from "@mainsail/constants";

import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";
import { constants } from "./constants.js";
import { Peer } from "./peer.js";
import { PeerRepository } from "./peer-repository.js";

describe<{
	app: Application;
	peerRepository: PeerRepository;
}>("PeerRepository", ({ it, assert, beforeEach, spy, clock }) => {
	const eventDispatcher = { dispatch: () => {}, listen: () => {} };
	const configuration: any = {};

	beforeEach((context) => {
		context.app = new Application();

		context.app
			.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue(configuration)
			.whenTagged("plugin", "p2p-service");
		// The port arrives as text when it comes from the environment.
		context.app
			.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue({ getRequired: () => "4002" })
			.whenTagged("plugin", "p2p-websocket");
		context.app.bind(Identifiers.Services.EventDispatcher.Service).toConstantValue(eventDispatcher);

		context.peerRepository = context.app.resolve(PeerRepository);
	});

	it("#getActivePeers - should return all the peers in an array", ({ peerRepository, app }) => {
		const peers = [
			app.resolve(Peer).init("176.165.66.55", 4000),
			app.resolve(Peer).init("176.165.44.33", 4000),
			app.resolve(Peer).init("2001:3984:3989::104", 4000),
		];

		for (const peer of peers) {
			peerRepository.setActivePeer(peer);
		}

		assert.equal(peerRepository.getActivePeers(), peers);
	});

	it("#getActivePeer - should return the peer by its ip", ({ peerRepository, app }) => {
		const peersByIp = {
			"176.165.44.33": app.resolve(Peer).init("176.165.44.33", 4000),
			"176.165.66.55": app.resolve(Peer).init("176.165.66.55", 4000),
			"2001:3984:3989::104": app.resolve(Peer).init("2001:3984:3989::104", 4000),
		};

		for (const peerIp of Object.values(peersByIp)) {
			peerRepository.setActivePeer(peerIp);
		}

		for (const [ip, peer] of Object.entries(peersByIp)) {
			assert.equal(peerRepository.getActivePeer(ip), peer);
		}
	});

	it("#getActivePeer - should throw when no peer exists for the ip", ({ peerRepository, app }) => {
		const peersByIp = {
			"176.165.44.33": app.resolve(Peer).init("176.165.44.33", 4000),
			"176.165.66.55": app.resolve(Peer).init("176.165.66.55", 4000),
			"2001:3984:3989::104": app.resolve(Peer).init("2001:3984:3989::104", 4000),
		};

		for (const peerIp of Object.values(peersByIp)) {
			peerRepository.setActivePeer(peerIp);
		}

		assert.throws(() => peerRepository.getActivePeer("127.0.0.1"));
	});

	it("#setActivePeer - should set the peer by its ip", ({ peerRepository, app }) => {
		const peersByIp = {
			"176.165.44.33": app.resolve(Peer).init("176.165.44.33", 4000),
			"176.165.66.55": app.resolve(Peer).init("176.165.66.55", 4000),
			"2001:3984:3989::104": app.resolve(Peer).init("2001:3984:3989::104", 4000),
		};

		for (const peer of Object.values(peersByIp)) {
			peerRepository.setActivePeer(peer);
		}

		for (const [ip, peer] of Object.entries(peersByIp)) {
			assert.equal(peerRepository.getActivePeer(ip), peer);
		}
	});

	it("#hasActivePeer - should return true if the peer exists", ({ peerRepository, app }) => {
		const peer = app.resolve(Peer).init("176.165.66.55", 4000);

		peerRepository.setActivePeer(peer);

		assert.true(peerRepository.hasActivePeer(peer.ip));
	});

	it("#hasActivePeer - should return false if the peer does not exist", ({ peerRepository }) => {
		assert.false(peerRepository.hasActivePeer("176.165.66.55"));
	});

	it("#getPendingPeers - should return the pending peers", ({ peerRepository, app }) => {
		const peers = [app.resolve(Peer).init("176.165.66.55", 4000), app.resolve(Peer).init("176.165.44.33", 4000)];

		for (const peer of peers) {
			peerRepository.setPendingPeer(peer);
		}

		assert.equal(peerRepository.getPendingPeers(), peers);
	});

	it("#setPendingPeer - should set the pending peer by its ip", ({ peerRepository, app }) => {
		const peersByIp = {
			"176.165.44.33": app.resolve(Peer).init("176.165.44.33", 4000),
			"176.165.66.55": app.resolve(Peer).init("176.165.66.55", 4000),
			"2001:3984:3989::104": app.resolve(Peer).init("2001:3984:3989::104", 4000),
		};
		for (const peer of Object.values(peersByIp)) {
			peerRepository.setPendingPeer(peer);
		}
		for (const ip of Object.keys(peersByIp)) {
			assert.true(peerRepository.hasPendingPeer(ip));
		}
		assert.equal(peerRepository.getPendingPeers(), Object.values(peersByIp));
	});

	it("#hasPendingPeer - should return true if the pending peer exists", ({ peerRepository: peerRepository, app }) => {
		const peer = app.resolve(Peer).init("176.165.66.55", 4000);

		peerRepository.setPendingPeer(peer);

		assert.true(peerRepository.hasPendingPeer(peer.ip));
	});

	it("#hasPendingPeer - should return false if the pending peer does not exist", ({
		peerRepository: peerRepository,
	}) => {
		assert.false(peerRepository.hasPendingPeer("176.165.66.55"));
	});

	it("#getKnownPeers - should return the known peers", ({ peerRepository, app }) => {
		const peers = [app.resolve(Peer).init("176.165.66.55", 4000), app.resolve(Peer).init("176.165.44.33", 4000)];

		for (const peer of peers) {
			peerRepository.setKnownPeer(peer);
		}

		assert.equal(peerRepository.getKnownPeers(), peers);
	});

	it("#setKnownPeer - should set the known peer by its ip", ({ peerRepository, app }) => {
		const peersByIp = {
			"176.165.44.33": app.resolve(Peer).init("176.165.44.33", 4000),
			"176.165.66.55": app.resolve(Peer).init("176.165.66.55", 4000),
			"2001:3984:3989::104": app.resolve(Peer).init("2001:3984:3989::104", 4000),
		};
		for (const peer of Object.values(peersByIp)) {
			peerRepository.setKnownPeer(peer);
		}
		assert.equal(peerRepository.getKnownPeers(), Object.values(peersByIp));
		for (const [ip, peer] of Object.entries(peersByIp)) {
			assert.is(peerRepository.getPeer(ip), peer);
		}
	});

	it("#forgetKnownPeer - should forget the known peer", ({ peerRepository, app }) => {
		const peer = app.resolve(Peer).init("176.165.66.55", 4000);

		peerRepository.setKnownPeer(peer);

		assert.equal(peerRepository.getKnownPeers(), [peer]);

		peerRepository.forgetKnownPeer(peer);

		assert.equal(peerRepository.getKnownPeers(), []);
	});

	it("#getPeer - should make a peer for an address we hold none for, on the port we listen on ourselves", ({
		peerRepository,
	}) => {
		const peer = peerRepository.getPeer("::ffff:176.165.66.55");

		assert.instance(peer, Peer);
		assert.equal(peer.ip, "176.165.66.55");
		assert.is(peer.port, 4002);
		// Made, not kept.
		assert.false(peerRepository.hasPeer(peer.ip));
		assert.is.not(peerRepository.getPeer("176.165.66.55"), peer);
	});

	it("#getPeer - should refuse what is not an address", ({ peerRepository }) => {
		assert.throws(() => peerRepository.getPeer("not-an-address"));
	});

	it("#getPeer - should hand back a known peer that was forgotten, for a while, with its dials counted anew", ({
		peerRepository,
	}) => {
		const fakeTimers = clock({ toFake: ["performance"] });
		const peer = peerRepository.getPeer("176.165.66.55");
		const other = peerRepository.getPeer("176.165.66.56");
		peerRepository.setKnownPeer(peer);
		peerRepository.setKnownPeer(other);
		peer.dialAttempts = 5;
		peer.recordFailedDownload();

		peerRepository.forgetKnownPeer(peer);

		// It is a peer no longer, and its dials are counted from the start should it become one again.
		assert.false(peerRepository.hasPeer(peer.ip));
		assert.equal(peerRepository.getKnownPeers(), [other]);
		assert.is(peer.dialAttempts, 0);

		// The very peer, however the address is written: what it did is not cleared by our forgetting it.
		const restored = peerRepository.getPeer("::ffff:176.165.66.55");
		assert.is(restored, peer);
		assert.is(restored.dialAttempts, 0);
		assert.true(restored.hasFailedDownloadRecently());

		// A peer we hold keeps the count of its dials, also while it is still among the forgotten.
		peerRepository.setKnownPeer(peer);
		peer.dialAttempts = 3;
		assert.is(peerRepository.getPeer(peer.ip), peer);
		assert.is(peer.dialAttempts, 3);
		peerRepository.forgetKnownPeer(peer);

		fakeTimers.tick(constants.FORGOTTEN_PEER_RETENTION - 1);
		assert.is(peerRepository.getPeer(peer.ip), peer);

		// Each peer has its own time.
		peerRepository.forgetKnownPeer(other);
		fakeTimers.tick(1);
		assert.is.not(peerRepository.getPeer(peer.ip), peer);
		assert.is(peerRepository.getPeer(other.ip), other);

		// Forgetting a peer again starts its time anew.
		fakeTimers.tick(constants.FORGOTTEN_PEER_RETENTION - 1);
		peerRepository.forgetKnownPeer(other);
		fakeTimers.tick(1);
		assert.is(peerRepository.getPeer(other.ip), other);

		fakeTimers.tick(constants.FORGOTTEN_PEER_RETENTION);
		assert.is.not(peerRepository.getPeer(other.ip), other);
	});

	it("#getPeer - should return the peer from whichever list holds it", ({ peerRepository, app }) => {
		const active = app.resolve(Peer).init("176.165.66.55", 4000);
		const pending = app.resolve(Peer).init("176.165.44.33", 4000);
		const known = app.resolve(Peer).init("176.165.22.11", 4000);

		peerRepository.setActivePeer(active);
		peerRepository.setPendingPeer(pending);
		peerRepository.setKnownPeer(known);

		assert.equal(peerRepository.getPeer(active.ip), active);
		assert.equal(peerRepository.getPeer(pending.ip), pending);
		assert.equal(peerRepository.getPeer(known.ip), known);
		// However the address is written.
		assert.is(peerRepository.getPeer(`::ffff:${active.ip}`), active);
	});

	it("#getPeer - should prefer the pending entry of an address that is also known", ({ peerRepository, app }) => {
		// A reconnecting peer: the known entry stays while a new object for the address is verified.
		const known = app.resolve(Peer).init("176.165.22.11", 4000);
		const pending = app.resolve(Peer).init("176.165.22.11", 4000);

		peerRepository.setKnownPeer(known);
		peerRepository.setPendingPeer(pending);

		assert.true(peerRepository.getPeer("176.165.22.11") === pending);
	});

	it("#removePeer - should remove the peer from every list", ({ peerRepository, app }) => {
		const active = app.resolve(Peer).init("176.165.66.55", 4000);
		const pending = app.resolve(Peer).init("176.165.44.33", 4000);
		const known = app.resolve(Peer).init("176.165.22.11", 4000);
		peerRepository.setActivePeer(active);
		peerRepository.setPendingPeer(pending);
		peerRepository.setKnownPeer(known);

		peerRepository.removePeer(active.ip);
		peerRepository.removePeer(pending.ip);
		peerRepository.removePeer(known.ip);
		peerRepository.removePeer("1.1.1.1");

		assert.false(peerRepository.hasActivePeer(active.ip));
		assert.false(peerRepository.hasPendingPeer(pending.ip));
		assert.equal(peerRepository.getKnownPeers(), []);
	});

	it("#removePeer - should keep aside a peer that was active or known, to be handed back as it was for a while", ({
		peerRepository,
		app,
	}) => {
		const fakeTimers = clock({ toFake: ["performance"] });
		const active = app.resolve(Peer).init("176.165.66.55", 4000);
		const pending = app.resolve(Peer).init("176.165.44.33", 4000);
		const known = app.resolve(Peer).init("176.165.22.11", 4000);
		peerRepository.setActivePeer(active);
		peerRepository.setPendingPeer(pending);
		peerRepository.setKnownPeer(known);
		// A known peer that is connecting again is in both lists.
		peerRepository.setPendingPeer(known);
		active.dialAttempts = 2;
		active.recordFailedDownload();

		for (const peer of [active, pending, known]) {
			peerRepository.removePeer(peer.ip);
			assert.false(peerRepository.hasPeer(peer.ip));
		}
		assert.is(active.dialAttempts, 0);

		// What the peer did is not cleared by its removal, a ban for one.
		const restored = peerRepository.getPeer(active.ip);
		assert.is(restored, active);
		assert.is(restored.dialAttempts, 0);
		assert.true(restored.hasFailedDownloadRecently());
		assert.is(peerRepository.getPeer(known.ip), known);
		// A peer that never got past pending is made anew.
		assert.is.not(peerRepository.getPeer(pending.ip), pending);

		fakeTimers.tick(constants.FORGOTTEN_PEER_RETENTION);
		assert.is.not(peerRepository.getPeer(active.ip), active);
		assert.is.not(peerRepository.getPeer(known.ip), known);
	});

	it("should announce active peers being set and forgotten, but not pending or known ones", ({
		peerRepository,
		app,
	}) => {
		const dispatch = spy(eventDispatcher, "dispatch");
		const active = app.resolve(Peer).init("176.165.66.55", 4000);
		const pending = app.resolve(Peer).init("176.165.44.33", 4000);
		const known = app.resolve(Peer).init("176.165.22.11", 4000);

		peerRepository.setActivePeer(active);
		// The event carries the peer's data, not the peer.
		dispatch.calledWith(Events.PeerEvent.Added, active.toData());

		peerRepository.setPendingPeer(pending);
		peerRepository.setKnownPeer(known);
		peerRepository.removePeer(pending.ip);
		peerRepository.removePeer(known.ip);
		dispatch.calledOnce();

		peerRepository.removePeer(active.ip);
		dispatch.calledWith(Events.PeerEvent.Removed, active.toData());
		dispatch.calledTimes(2);

		// Removing a peer that is not active announces nothing.
		peerRepository.removePeer(active.ip);
		dispatch.calledTimes(2);
	});

	it("#hasMinimumPeers - should compare the active peers with the minimum network reach", ({
		peerRepository,
		app,
	}) => {
		configuration.getRequired = () => 1;
		assert.false(peerRepository.hasMinimumPeers());

		// Pending and known peers do not count.
		peerRepository.setPendingPeer(app.resolve(Peer).init("176.165.44.33", 4000));
		peerRepository.setKnownPeer(app.resolve(Peer).init("176.165.22.11", 4000));
		assert.false(peerRepository.hasMinimumPeers());

		peerRepository.setActivePeer(app.resolve(Peer).init("176.165.66.55", 4000));
		assert.true(peerRepository.hasMinimumPeers());
	});

	it("#hasMinimumPeers - should always hold with a minimum network reach of 0", ({ peerRepository }) => {
		configuration.getRequired = () => 0;

		assert.true(peerRepository.hasMinimumPeers());
	});

	it("#demotePeer - should turn an active peer into a known one and drop a pending one", ({
		peerRepository,
		app,
	}) => {
		const active = app.resolve(Peer).init("176.165.66.55", 4000);
		const pending = app.resolve(Peer).init("176.165.44.33", 4000);
		peerRepository.setActivePeer(active);
		peerRepository.setPendingPeer(pending);

		peerRepository.demotePeer(active.ip);
		assert.false(peerRepository.hasActivePeer(active.ip));
		assert.equal(peerRepository.getKnownPeers(), [active]);

		peerRepository.demotePeer(pending.ip);
		assert.false(peerRepository.hasPendingPeer(pending.ip));
		assert.equal(peerRepository.getKnownPeers(), [active]);

		// Unknown or already known addresses are left alone.
		peerRepository.demotePeer("1.1.1.1");
		peerRepository.demotePeer(active.ip);
		assert.equal(peerRepository.getKnownPeers(), [active]);
	});

	it("#setActivePeer - should take the peer off the pending and known lists", ({ peerRepository, app }) => {
		const peer = app.resolve(Peer).init("176.165.66.55", 4000);
		peerRepository.setKnownPeer(peer);
		peerRepository.setPendingPeer(peer);

		peerRepository.setActivePeer(peer);

		assert.equal(peerRepository.getActivePeer(peer.ip), peer);
		assert.false(peerRepository.hasPendingPeer(peer.ip));
		assert.equal(peerRepository.getKnownPeers(), []);
	});

	it("should keep a known peer known while it is pending", ({ peerRepository, app }) => {
		const demoted = app.resolve(Peer).init("176.165.66.55", 4000);
		const removed = app.resolve(Peer).init("176.165.44.33", 4000);
		for (const peer of [demoted, removed]) {
			peerRepository.setKnownPeer(peer);
			peerRepository.setPendingPeer(peer);
		}

		peerRepository.demotePeer(demoted.ip);
		assert.false(peerRepository.hasPendingPeer(demoted.ip));
		assert.equal(peerRepository.getKnownPeers(), [demoted, removed]);

		peerRepository.removePeer(removed.ip);
		assert.false(peerRepository.hasPeer(removed.ip));
	});
});
