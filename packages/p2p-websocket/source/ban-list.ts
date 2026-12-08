import type { Contracts } from "@mainsail/contracts";

import { Enums, Identifiers } from "@mainsail/constants";
import { inject, injectable, tagged } from "@mainsail/container";

// Addresses that may not connect, each until a timestamp in milliseconds. Deciding whom to ban is
// the caller's job and for how long is a setting; this stores the result and enforces it at accept time.
@injectable()
export class BanList implements Contracts.P2PWebSocket.BanList {
	@inject(Identifiers.ServiceProvider.Configuration)
	@tagged("plugin", "p2p-websocket")
	private readonly configuration!: Contracts.Kernel.PluginConfiguration;

	readonly #bans = new Map<string, number>();

	public ban(ip: string): void {
		this.#sweep();

		const banTime = this.configuration.getRequired<number>("server.banTime");

		this.#bans.set(ip, Date.now() + banTime * 60_000);
	}

	public unban(ip: string): void {
		this.#bans.delete(ip);
	}

	public isBanned(ip: string): boolean {
		const until = this.#bans.get(ip);
		if (until === undefined) {
			return false;
		}

		if (until <= Date.now()) {
			this.#bans.delete(ip);
			return false;
		}

		return true;
	}

	public all(): { ip: string; until: number }[] {
		this.#sweep();
		return [...this.#bans].map(([ip, until]) => ({ ip, until }));
	}

	public verify(ip: string): Enums.P2P.CloseReason | undefined {
		return this.isBanned(ip) ? Enums.P2P.CloseReason.Banned : undefined;
	}

	// Expired bans are otherwise only dropped when their own address is looked up again.
	#sweep(): void {
		const now = Date.now();
		for (const [ip, until] of this.#bans) {
			if (until <= now) {
				this.#bans.delete(ip);
			}
		}
	}
}
