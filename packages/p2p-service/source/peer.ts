import type { Contracts } from "@mainsail/contracts";
import type { Interfaces } from "@mainsail/p2p-websocket";

import { Enums, Events, Identifiers } from "@mainsail/constants";
import { inject, injectable } from "@mainsail/container";
import { assert, IpAddress } from "@mainsail/utils";

import type { Peer as PeerInterface } from "./interfaces/index.js";

import { constants } from "./constants.js";

@injectable()
export class Peer implements PeerInterface {
	@inject(Identifiers.Services.EventDispatcher.Service)
	private readonly events!: Contracts.Kernel.EventDispatcher;

	public ip!: string;

	public port!: number;

	public protocol!: Contracts.P2PService.PeerProtocol;

	public latency: number | undefined;

	public plugins: Contracts.P2PService.PeerPlugins = {};

	public connection?: Interfaces.Connection;

	public lastDialAt = 0;

	public dialAttempts = 0;

	public lastHeaderAt = 0;

	#header: Contracts.P2PService.HeaderData | undefined;
	#lastFailedDownloadAt = 0;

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
		const previousHeader = this.#header;

		this.#header = header;
		this.lastHeaderAt = Date.now();

		if (previousHeader === undefined) {
			return;
		}

		if (previousHeader.blockNumber !== this.#header.blockNumber) {
			void this.events.dispatch(Events.PeerEvent.Updated, this.toData());
		}
	}

	public setLatency(latency: number): void {
		this.latency = latency;
	}

	// See FAILED_DOWNLOAD_COOLDOWN: the downloaders note a failed download here and pass over a peer
	// with a fresh note, whether a header of its own or a retry would have chosen it.
	public recordFailedDownload(): void {
		this.#lastFailedDownloadAt = Date.now();
	}

	public hasFailedDownloadRecently(): boolean {
		return Date.now() - this.#lastFailedDownloadAt < constants.FAILED_DOWNLOAD_COOLDOWN;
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
