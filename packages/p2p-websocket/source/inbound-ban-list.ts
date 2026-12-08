import type { Contracts } from "@mainsail/contracts";

import { Enums } from "@mainsail/constants";
import { injectable } from "@mainsail/container";

@injectable()
export class InboundBanList implements Contracts.P2PWebSocket.InboundBanList {
	readonly #bans = new Map<string, number>();

	public ban(ip: string, until: number): void {
		const now = Date.now();
		for (const [bannedIp, bannedUntil] of this.#bans) {
			if (bannedUntil <= now) {
				this.#bans.delete(bannedIp);
			}
		}

		this.#bans.set(ip, until);
	}

	public verify(ip: string, direction: Enums.P2P.Direction): Enums.P2P.CloseReason | undefined {
		if (direction !== Enums.P2P.Direction.Inbound) {
			return undefined;
		}

		const until = this.#bans.get(ip);

		return until !== undefined && until > Date.now() ? Enums.P2P.CloseReason.Banned : undefined;
	}
}
