import { Enums, Events, Identifiers } from "@mainsail/constants";
import { ConnectionError } from "@mainsail/exceptions";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { PeerDisposer } from "./peer-disposer.js";

describe<{
	disposer: PeerDisposer;
	repository: any;
	websocketService: any;
	configuration: any;
	events: any;
}>("PeerDisposer", ({ it, assert, beforeEach, spy, clock }) => {
	// A peer as the disposer sees it: an address and its plain data.
	const makePeer = (ip: string, version?: string) => ({ ip, toData: () => ({ ip, version }) });

	beforeEach((context) => {
		context.repository = {
			demotePeer: () => {},
			getActivePeers: () => [],
			getPendingPeers: () => [],
			hasPeer: () => false,
			removePeer: () => {},
		};
		context.events = { dispatch: async () => {} };
		context.configuration = { getRequired: () => 3 };
		context.websocketService = {
			ban: () => {},
			bans: () => [],
			disconnect: async () => {},
			isBanned: () => false,
			terminate: () => {},
		};
		const app = new Application();
		app.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue(context.configuration)
			.whenTagged("plugin", "p2p-service");
		app.bind(Identifiers.P2P.WebSocket.Service).toConstantValue(context.websocketService);
		app.bind(Identifiers.P2P.Peer.Repository).toConstantValue(context.repository);
		app.bind(Identifiers.P2P.Peer.Factory).toConstantValue((ip: string) => makePeer(ip));
		app.bind(Identifiers.Services.EventDispatcher.Service).toConstantValue(context.events);
		app.bind(Identifiers.Services.Log.Service).toConstantValue({ debug: () => {} });

		context.disposer = app.resolve(PeerDisposer);
	});

	it("#banPeer - should take the peer off the active list at once, without a ban, when its connection failed", ({
		disposer,
		repository,
		websocketService,
		events,
	}) => {
		const ban = spy(websocketService, "ban");
		const disconnect = spy(websocketService, "disconnect");
		const terminate = spy(websocketService, "terminate");
		const demotePeer = spy(repository, "demotePeer");
		const removePeer = spy(repository, "removePeer");
		const dispatch = spy(events, "dispatch");

		const reasons = [
			Enums.P2P.CloseReason.LocalClose,
			Enums.P2P.CloseReason.RemoteClose,
			Enums.P2P.CloseReason.RequestTimeout,
			Enums.P2P.CloseReason.HeartbeatTimeout,
			Enums.P2P.CloseReason.NotOpen,
		];
		for (const reason of reasons) {
			disposer.banPeer("1.1.1.1", new ConnectionError(reason, "gone"));
		}

		// Not when the close arrives: whoever turns to another peer next must not get this one again.
		demotePeer.calledTimes(reasons.length);
		demotePeer.calledWith("1.1.1.1");
		// The transport is already closing the connection, and the peer stays known.
		ban.neverCalled();
		disconnect.neverCalled();
		terminate.neverCalled();
		removePeer.neverCalled();
		dispatch.neverCalled();
	});

	it("#banPeer - should leave a peer alone that our own request queue had no room for", ({
		disposer,
		repository,
		websocketService,
		events,
	}) => {
		const ban = spy(websocketService, "ban");
		const demotePeer = spy(repository, "demotePeer");
		const removePeer = spy(repository, "removePeer");
		const dispatch = spy(events, "dispatch");

		disposer.banPeer(
			"1.1.1.1",
			new ConnectionError(Enums.P2P.CloseReason.RequestQueueFull, "64 requests already queued"),
		);

		ban.neverCalled();
		demotePeer.neverCalled();
		removePeer.neverCalled();
		dispatch.neverCalled();
	});

	it("#banPeer - should ban and forget the peer for any other error", ({
		disposer,
		repository,
		websocketService,
	}) => {
		const fakeTimers = clock({ now: 1_000_000, toFake: ["Date"] });
		const ban = spy(websocketService, "ban");
		const removePeer = spy(repository, "removePeer");

		disposer.banPeer("1.1.1.1", new Error("bad block"));

		ban.calledWith("1.1.1.1", 1_000_000 + 3 * 60 * 1000);
		removePeer.calledWith("1.1.1.1");

		fakeTimers.restore();
	});

	it("#banPeer - should turn the peer out and announce it, as a ban that ends now, without a ban time", ({
		disposer,
		repository,
		websocketService,
		configuration,
		events,
	}) => {
		const fakeTimers = clock({ now: 1_000_000, toFake: ["Date"] });
		configuration.getRequired = () => 0;
		const peer = makePeer("1.1.1.1", "0.0.1");
		repository.hasPeer = () => true;
		repository.getPeer = () => peer;
		const ban = spy(websocketService, "ban");
		const terminate = spy(websocketService, "terminate");
		const removePeer = spy(repository, "removePeer");
		const dispatch = spy(events, "dispatch");

		disposer.banPeer("1.1.1.1", new Error("bad block"));

		// The address is on no ban list and may come back at once.
		ban.neverCalled();
		terminate.calledWith("1.1.1.1");
		removePeer.calledWith("1.1.1.1");
		dispatch.calledOnce();
		dispatch.calledWith(Events.PeerEvent.Banned, {
			peer: peer.toData(),
			reason: "bad block",
			until: fakeTimers.now,
		});
	});

	it("#banPeer - should not announce an address again that it no longer holds a peer for, without a ban time", ({
		disposer,
		configuration,
		websocketService,
		events,
	}) => {
		// Several failures of one peer often arrive together. With a ban time the ban list stops the second
		// one; without it the peer is gone after the first.
		configuration.getRequired = () => 0;
		const terminate = spy(websocketService, "terminate");
		const dispatch = spy(events, "dispatch");

		disposer.banPeer("1.1.1.1", new Error("bad block"));

		terminate.calledWith("1.1.1.1");
		dispatch.neverCalled();
	});

	it("#banPeer - should not ban an address again while it is banned", ({
		disposer,
		repository,
		websocketService,
		events,
	}) => {
		websocketService.isBanned = () => true;
		const ban = spy(websocketService, "ban");
		const removePeer = spy(repository, "removePeer");
		const dispatch = spy(events, "dispatch");

		disposer.banPeer("1.1.1.1", new Error("bad block"));

		ban.neverCalled();
		removePeer.neverCalled();
		dispatch.neverCalled();
	});

	it("#banPeer - should announce the ban with the reason and its end, before the peer is removed", ({
		disposer,
		repository,
		websocketService,
		events,
	}) => {
		const fakeTimers = clock({ now: 1_000_000, toFake: ["Date"] });
		repository.hasPeer = () => true;
		repository.getPeer = () => makePeer("1.1.1.1", "0.0.1");

		const order: string[] = [];
		websocketService.ban = () => order.push("ban");
		repository.removePeer = () => order.push("removePeer");
		let announced: unknown[] = [];
		events.dispatch = async (...arguments_: unknown[]) => {
			order.push("dispatch");
			announced = arguments_;
		};

		disposer.banPeer("1.1.1.1", new Error("bad block"));

		assert.equal(order, ["ban", "dispatch", "removePeer"]);
		assert.equal(announced, [
			Events.PeerEvent.Banned,
			{
				peer: { ip: "1.1.1.1", version: "0.0.1" },
				reason: "bad block",
				until: 1_000_000 + 3 * 60 * 1000,
			},
		]);

		fakeTimers.restore();
	});

	it("#banPeer - should describe an address we keep no peer for by a fresh one", ({ disposer, events }) => {
		let announced: { peer?: unknown } = {};
		events.dispatch = async (_: string, data: { peer: unknown }) => {
			announced = data;
		};

		disposer.banPeer("4.4.4.4", new Error("bad message"));

		assert.equal(announced.peer, { ip: "4.4.4.4", version: undefined });
	});

	it("#disposePeers - should tear every pending and active connection down at once", async ({
		disposer,
		repository,
		websocketService,
	}) => {
		repository.getPendingPeers = () => [{ ip: "1.1.1.1" }];
		repository.getActivePeers = () => [{ ip: "2.2.2.2" }, { ip: "3.3.3.3" }];
		const terminate = spy(websocketService, "terminate");
		const disconnect = spy(websocketService, "disconnect");

		await disposer.disposePeers();

		terminate.calledTimes(3);
		terminate.calledWith("1.1.1.1", Enums.P2P.CloseReason.Shutdown);
		terminate.calledWith("3.3.3.3", Enums.P2P.CloseReason.Shutdown);
		disconnect.neverCalled();
	});

	it("#disposePeer - should close the connection politely and keep the peer as a known one", ({
		disposer,
		repository,
		websocketService,
	}) => {
		const disconnect = spy(websocketService, "disconnect");
		const terminate = spy(websocketService, "terminate");
		const ban = spy(websocketService, "ban");
		const demotePeer = spy(repository, "demotePeer");
		const removePeer = spy(repository, "removePeer");

		disposer.disposePeer("1.1.1.1");

		disconnect.calledOnce();
		disconnect.calledWith("1.1.1.1");
		demotePeer.calledOnce();
		demotePeer.calledWith("1.1.1.1");
		terminate.neverCalled();
		ban.neverCalled();
		removePeer.neverCalled();
	});

	it("#bannedPeers - should list the banned addresses with the time their bans have left", ({
		disposer,
		websocketService,
	}) => {
		clock({ now: 1_000_000, toFake: ["Date"] });
		websocketService.bans = () => [
			{ ip: "1.1.1.1", until: 1_060_000 },
			{ ip: "2.2.2.2", until: 1_000_500 },
		];

		assert.equal(disposer.bannedPeers(), [
			{ ip: "1.1.1.1", timeout: 60_000 },
			{ ip: "2.2.2.2", timeout: 500 },
		]);
	});

	it("#bannedPeers - should list nothing while nobody is banned", ({ disposer }) => {
		assert.equal(disposer.bannedPeers(), []);
	});
});
