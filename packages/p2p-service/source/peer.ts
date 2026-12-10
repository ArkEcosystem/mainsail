import type { Contracts } from "@mainsail/contracts";

import { Enums } from "@mainsail/constants";
import { injectable } from "@mainsail/container";
import { assert, IpAddress } from "@mainsail/utils";

import { constants } from "./constants.js";

@injectable()
export class Peer implements Contracts.P2PService.Peer {
	public ip!: string;

	public port!: number;

	public protocol!: Contracts.P2PService.PeerProtocol;

	public latency: number | undefined;

	public plugins: Contracts.P2PService.PeerPlugins = {};

	public connection?: Contracts.P2PWebSocket.Connection;

	// The three times below are read off the clock that only runs forward (performance.now): they are
	// compared with intervals, and the time of day can be set. Before the first dial, header or failed
	// download they hold a time before every other.
	public lastDialAt = Number.NEGATIVE_INFINITY;

	public dialAttempts = 0;

	public lastHeaderAt = Number.NEGATIVE_INFINITY;

	#header: Contracts.P2PService.HeaderData | undefined;
	#lastFailedDownloadAt = Number.NEGATIVE_INFINITY;
	#failedDownloads = 0;

	public init(ip: string, port: number): Peer {
		this.ip = ip;
		this.port = port;
		this.protocol = Enums.Api.Protocol.Http;

		return this;
	}

	public get socketUrl(): string {
		return `ws://${IpAddress.normalizeAddress(this.ip)}:${this.port}`;
	}

	// The version of its software the peer named when it connected. A peer we were never connected to has
	// none; one that lost its connection keeps it until the next connection.
	public get version(): string | undefined {
		return this.connection?.remoteVersion;
	}

	public get header(): Contracts.P2PService.HeaderData {
		// State can be undefined when the peer is not yet verified.
		assert.defined(this.#header);

		return this.#header;
	}

	public set header(header: Contracts.P2PService.HeaderData) {
		this.#header = header;
		this.lastHeaderAt = performance.now();
	}

	public setLatency(latency: number): void {
		this.latency = latency;
	}

	// See FAILED_DOWNLOAD_COOLDOWN: the downloaders note a failed download here and pass over a peer
	// with a fresh note, whether a header of its own or a retry would have chosen it.
	public recordFailedDownload(): void {
		this.#failedDownloads++;
		this.#lastFailedDownloadAt = performance.now();
	}

	public hasFailedDownloadRecently(): boolean {
		const cooldown = Math.min(
			constants.FAILED_DOWNLOAD_COOLDOWN * 2 ** (this.#failedDownloads - 1),
			constants.FAILED_DOWNLOAD_COOLDOWN_MAX,
		);

		return performance.now() - this.#lastFailedDownloadAt < cooldown;
	}

	public toBroadcast(): Contracts.P2PService.PeerBroadcast {
		return {
			ip: this.ip,
			port: this.port,
			protocol: this.protocol,
		};
	}

	// Copies, so that what is handed out does not change with the peer or reach into it.
	public toData(): Contracts.P2PService.PeerData {
		return {
			header: this.#header ? { ...this.#header } : undefined,
			ip: this.ip,
			latency: this.latency,
			plugins: { ...this.plugins },
			port: this.port,
			version: this.version,
		};
	}
}
