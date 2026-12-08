import type { Connection } from "../p2p-websocket/index.js";
import type { PeerProtocol } from "./enums.js";
import type { HeaderData } from "./header.js";

export interface PeerPlugins {
	[name: string]: { enabled: boolean; port: number; estimateTotalCount?: boolean };
}

export interface Peer {
	readonly port: number;
	readonly protocol: PeerProtocol;

	readonly ip: string;
	readonly socketUrl: string;

	readonly version: string | undefined;
	readonly latency: number | undefined;

	connection?: Connection;

	lastDialAt: number;
	dialAttempts: number;
	lastHeaderAt: number;

	header: HeaderData;
	plugins: PeerPlugins;

	setLatency(latency: number): void;

	recordFailedDownload(): void;
	hasFailedDownloadRecently(): boolean;

	toBroadcast(): PeerBroadcast;
	toData(): PeerData;
}

export interface PeerData {
	ip: string;
	port: number;
	version: string | undefined;
	latency: number | undefined;
	plugins: PeerPlugins;
	header: HeaderData | undefined;
}

export interface PeerBroadcast {
	ip: string;
	port: number;
	protocol: PeerProtocol;
}

export interface PeerState {
	blockNumber: number;
	blockHash: string;
}

export interface PeerConfig {
	network: {
		version: number;
		name: string;
		nethash: string;
		explorer: string;
		token: {
			name: string;
			symbol: string;
		};
	};
	plugins: PeerPlugins;
}

export type PeerFactory = (ip: string) => Peer;
