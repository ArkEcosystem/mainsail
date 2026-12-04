import type { Peer } from "./peer.js";

export interface PeerRepository {
	hasPeer(ip: string): boolean;
	getPeer(ip: string): Peer;

	getActivePeers(): Peer[];
	getActivePeer(ip: string): Peer;
	setActivePeer(peer: Peer): void;
	hasActivePeer(ip: string): boolean;

	getPendingPeers(): Peer[];
	setPendingPeer(peer: Peer): void;
	hasPendingPeer(ip: string): boolean;

	getKnownPeers(): Peer[];
	getKnownPeer(ip: string): Peer;
	setKnownPeer(peer: Peer): void;
	forgetKnownPeer(peer: Peer): void;
	hasKnownPeer(ip: string): boolean;

	findForgottenPeer(ip: string): Peer | undefined;

	removePeer(ip: string): void;

	demotePeer(ip: string): void;

	hasMinimumPeers(): boolean;
}
