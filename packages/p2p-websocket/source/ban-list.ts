import type { Contracts } from "@mainsail/contracts";

import { Enums } from "@mainsail/constants";
import { injectable } from "@mainsail/container";

// Addresses that may not connect, each until a timestamp in milliseconds. Deciding whom to ban is
// the caller's job; this only stores the result and enforces it at accept time. An inbound ban
// refuses the sockets of an address and leaves our own dial to it alone.
@injectable()
export class BanList implements Contracts.P2PWebSocket.BanList {
	readonly #bans = new Map<string, number>();
	readonly #inboundBans = new Map<string, number>();

	public ban(ip: string, until: number): void {
		this.#sweep(this.#bans);
		this.#bans.set(ip, until);
	}

	public banInbound(ip: string, until: number): void {
		this.#sweep(this.#inboundBans);
		this.#inboundBans.set(ip, until);
	}

	public unban(ip: string): void {
		this.#bans.delete(ip);
	}

	public isBanned(ip: string): boolean {
		return this.#has(this.#bans, ip);
	}

	public all(): { ip: string; until: number }[] {
		this.#sweep(this.#bans);
		return [...this.#bans].map(([ip, until]) => ({ ip, until }));
	}

	public verify(ip: string, direction: Enums.P2P.Direction): Enums.P2P.CloseReason | undefined {
		const isBanned = this.isBanned(ip) || (direction === Enums.P2P.Direction.Inbound && this.#isBannedInbound(ip));

		return isBanned ? Enums.P2P.CloseReason.Banned : undefined;
	}

	#isBannedInbound(ip: string): boolean {
		return this.#has(this.#inboundBans, ip);
	}

	#has(bans: Map<string, number>, ip: string): boolean {
		const until = bans.get(ip);
		if (until === undefined) {
			return false;
		}

		if (until <= Date.now()) {
			bans.delete(ip);
			return false;
		}

		return true;
	}

	// Expired bans are otherwise only dropped when their own address is looked up again.
	#sweep(bans: Map<string, number>): void {
		const now = Date.now();
		for (const [ip, until] of bans) {
			if (until <= now) {
				bans.delete(ip);
			}
		}
	}
}
