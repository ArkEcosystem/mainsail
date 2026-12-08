import type { Contracts } from "@mainsail/contracts";

import { Enums, Identifiers } from "@mainsail/constants";
import { inject, injectable, tagged } from "@mainsail/container";

@injectable()
export class InboundBanList implements Contracts.P2PWebSocket.InboundBanList {
	@inject(Identifiers.ServiceProvider.Configuration)
	@tagged("plugin", "p2p-websocket")
	private readonly configuration!: Contracts.Kernel.PluginConfiguration;

	readonly #bans = new Map<string, number>();

	public ban(ip: string): void {
		const now = Date.now();
		for (const [bannedIp, bannedUntil] of this.#bans) {
			if (bannedUntil <= now) {
				this.#bans.delete(bannedIp);
			}
		}

		const banTime = this.configuration.getRequired<number>("server.inboundBanTime");

		this.#bans.set(ip, now + banTime * 60_000);
	}

	public verify(ip: string, direction: Enums.P2P.Direction): Enums.P2P.CloseReason | undefined {
		if (direction !== Enums.P2P.Direction.Inbound) {
			return undefined;
		}

		const until = this.#bans.get(ip);

		return until !== undefined && until > Date.now() ? Enums.P2P.CloseReason.Banned : undefined;
	}
}
