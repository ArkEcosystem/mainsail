import type { Contracts } from "@mainsail/contracts";
import type { Service as WebSocketService } from "@mainsail/p2p-websocket";

import { Events, Identifiers } from "@mainsail/constants";
import { inject, injectable, tagged } from "@mainsail/container";
import { CloseReason, ConnectionError } from "@mainsail/p2p-websocket";
import dayjs from "dayjs";

@injectable()
export class PeerDisposer implements Contracts.P2PService.PeerDisposer {
	@inject(Identifiers.ServiceProvider.Configuration)
	@tagged("plugin", "p2p-service")
	private readonly configuration!: Contracts.Kernel.PluginConfiguration;

	@inject(Identifiers.P2P.WebSocket.Service)
	private readonly websocketService!: WebSocketService;

	@inject(Identifiers.P2P.Peer.Repository)
	private readonly repository!: Contracts.P2PService.PeerRepository;

	@inject(Identifiers.P2P.Peer.Factory)
	private readonly peerFactory!: Contracts.P2PService.PeerFactory;

	@inject(Identifiers.Services.EventDispatcher.Service)
	private readonly events!: Contracts.Kernel.EventDispatcher;

	@inject(Identifiers.Services.Log.Service)
	private readonly logger!: Contracts.Kernel.Logger;

	// The ban list of the transport is the single record of bans; it also refuses banned sockets.
	// A failure of the connection itself is not the peer's doing and costs it no ban. The transport is
	// already closing that connection, but the close arrives later; the peer leaves the active list here
	// and now, so that nobody is handed a peer that can no longer be talked to. A request our own queue
	// had no room for says nothing about the peer or its connection and changes nothing.
	// For any other error the connection is torn down: without a ban time the address may come back at
	// once, but a peer that is in no list must not keep a connection.
	public banPeer(ip: string, error: Error): void {
		if (error instanceof ConnectionError) {
			if (error.reason !== CloseReason.RequestQueueFull) {
				this.repository.demotePeer(ip);
			}

			return;
		}

		// Several failures of one peer often arrive together; the first one bans it and the ban is not
		// extended by the rest.
		if (this.websocketService.isBanned(ip)) {
			return;
		}

		this.logger.debug(`Banning peer ${ip}, because: ${error.message}`, "p2p");

		const timeout = this.configuration.getRequired<number>("peerBanTime");
		const until = dayjs().add(timeout, "minute").valueOf();
		const hasPeer = this.repository.hasPeer(ip);

		if (timeout > 0) {
			this.websocketService.ban(ip, until);
		} else {
			this.websocketService.terminate(ip);
		}

		// Announced before the peer leaves the lists, so that the ban of an active peer comes before its
		// removal. A ban is by address: it may hit a peer in any list, or an address we keep no peer for,
		// which is then described by a fresh one. Without a ban time the peer is turned out all the same
		// and that is announced too, as a ban that ends now; such an address is on no ban list that would
		// stop a second failure from being announced, so it is announced only while we still hold its peer.
		if (timeout > 0 || hasPeer) {
			const peer = hasPeer ? this.repository.getPeer(ip) : this.peerFactory(ip);

			void this.events.dispatch(Events.PeerEvent.Banned, { peer: peer.toData(), reason: error.message, until });
		}

		// Banned addresses are forgotten entirely, the loop must not dial them.
		this.repository.removePeer(ip);
	}

	// Closes the connection politely; an active peer becomes known again so the service loop can dial it
	// later. Also runs when a connection closes by itself. The closed connection stays on the peer;
	// everything that sends checks that it is open.
	public disposePeer(ip: string): void {
		void this.websocketService.disconnect(ip);
		this.repository.demotePeer(ip);
	}

	// Shutdown: a graceful close waits for every peer's closing handshake, up to the socket's own timeout
	// on a dead link, so the connections are torn down at once instead.
	public async disposePeers(): Promise<void> {
		for (const peer of [...this.repository.getPendingPeers(), ...this.repository.getActivePeers()]) {
			this.websocketService.terminate(peer.ip, CloseReason.Shutdown);
		}
	}

	public bannedPeers(): { ip: string; timeout: number }[] {
		const now = Date.now();

		return this.websocketService.bans().map(({ ip, until }) => ({ ip, timeout: until - now }));
	}
}
