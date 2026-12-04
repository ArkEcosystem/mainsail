import type { Contracts } from "@mainsail/contracts";

import { Events, Identifiers } from "@mainsail/constants";
import { inject, injectable, tagged } from "@mainsail/container";
import { assert, IpAddress } from "@mainsail/utils";

import { constants } from "./constants.js";
import { Peer } from "./peer.js";

@injectable()
export class PeerRepository implements Contracts.P2PService.PeerRepository {
	@inject(Identifiers.ServiceProvider.Configuration)
	@tagged("plugin", "p2p-service")
	private readonly configuration!: Contracts.Kernel.PluginConfiguration;

	@inject(Identifiers.ServiceProvider.Configuration)
	@tagged("plugin", "p2p-websocket")
	private readonly websocketConfiguration!: Contracts.Kernel.PluginConfiguration;

	@inject(Identifiers.Services.EventDispatcher.Service)
	private readonly events!: Contracts.Kernel.EventDispatcher;

	readonly #peers: Map<string, Contracts.P2PService.Peer> = new Map<string, Contracts.P2PService.Peer>();
	readonly #peersPending: Map<string, Contracts.P2PService.Peer> = new Map<string, Contracts.P2PService.Peer>();
	readonly #peersKnown: Map<string, Contracts.P2PService.Peer> = new Map<string, Contracts.P2PService.Peer>();
	readonly #peersForgotten = new Map<string, { peer: Contracts.P2PService.Peer; forgottenAt: number }>();

	public hasPeer(ip: string): boolean {
		return this.#peers.has(ip) || this.#peersPending.has(ip) || this.#peersKnown.has(ip);
	}

	public getPeer(ip: string): Contracts.P2PService.Peer {
		const sanitizedIp = IpAddress.sanitizeRemoteAddress(ip);
		assert.string(sanitizedIp);

		const peer =
			this.#peers.get(sanitizedIp) ?? this.#peersPending.get(sanitizedIp) ?? this.#peersKnown.get(sanitizedIp);
		if (peer) {
			return peer;
		}

		this.#dropExpiredForgottenPeers();

		const forgottenPeer = this.#peersForgotten.get(sanitizedIp)?.peer;
		if (forgottenPeer) {
			forgottenPeer.dialAttempts = 0;

			return forgottenPeer;
		}

		return new Peer().init(sanitizedIp, Number(this.websocketConfiguration.getRequired<number>("server.port")));
	}

	public getActivePeers(): Contracts.P2PService.Peer[] {
		return [...this.#peers.values()];
	}

	public getActivePeer(ip: string): Contracts.P2PService.Peer {
		const peer: Contracts.P2PService.Peer | undefined = this.#peers.get(ip);

		assert.defined(peer);

		return peer;
	}

	// An active peer is in no other list. Active peers are announced, as plain data; pending and known
	// ones are internal to this package.
	public setActivePeer(peer: Contracts.P2PService.Peer): void {
		this.#peersPending.delete(peer.ip);
		this.#peersKnown.delete(peer.ip);
		this.#peers.set(peer.ip, peer);

		void this.events.dispatch(Events.PeerEvent.Added, peer.toData());
	}

	public hasActivePeer(ip: string): boolean {
		return this.#peers.has(ip);
	}

	public getPendingPeers(): Contracts.P2PService.Peer[] {
		return [...this.#peersPending.values()];
	}

	public setPendingPeer(peer: Contracts.P2PService.Peer): void {
		this.#peersPending.set(peer.ip, peer);
	}

	public hasPendingPeer(ip: string): boolean {
		return this.#peersPending.has(ip);
	}

	public getKnownPeers(): Contracts.P2PService.Peer[] {
		return [...this.#peersKnown.values()];
	}

	public setKnownPeer(peer: Contracts.P2PService.Peer): void {
		this.#peersKnown.set(peer.ip, peer);
	}

	public forgetKnownPeer(peer: Contracts.P2PService.Peer): void {
		this.#peersKnown.delete(peer.ip);

		this.#setForgottenPeer(peer);
	}

	public removePeer(ip: string): void {
		const peer = this.#forgetActivePeer(ip) ?? this.#peersKnown.get(ip);

		this.#peersPending.delete(ip);
		this.#peersKnown.delete(ip);

		if (peer) {
			this.#setForgottenPeer(peer);
		}
	}

	public demotePeer(ip: string): void {
		const peer = this.#forgetActivePeer(ip);
		if (peer) {
			this.setKnownPeer(peer);

			return;
		}

		this.#peersPending.delete(ip);
	}

	public hasMinimumPeers(): boolean {
		return this.getActivePeers().length >= this.configuration.getRequired<number>("minimumNetworkReach");
	}

	#setForgottenPeer(peer: Contracts.P2PService.Peer): void {
		this.#dropExpiredForgottenPeers();
		this.#peersForgotten.set(peer.ip, { forgottenAt: performance.now(), peer });
	}

	#dropExpiredForgottenPeers(): void {
		const now = performance.now();

		for (const [ip, { forgottenAt }] of this.#peersForgotten) {
			if (now - forgottenAt >= constants.FORGOTTEN_PEER_RETENTION) {
				this.#peersForgotten.delete(ip);
			}
		}
	}

	#forgetActivePeer(ip: string): Contracts.P2PService.Peer | undefined {
		const peer = this.#peers.get(ip);

		if (peer) {
			this.#peers.delete(ip);

			void this.events.dispatch(Events.PeerEvent.Removed, peer.toData());
		}

		return peer;
	}
}
