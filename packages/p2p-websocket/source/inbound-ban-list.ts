import type { Contracts } from "@mainsail/contracts";

import { Enums } from "@mainsail/constants";
import { injectable } from "@mainsail/container";

import { constants } from "./constants.js";

@injectable()
export class InboundBanList implements Contracts.P2PWebSocket.InboundBanList {
	readonly #bans = new Map<string, number>();

	public ban(ip: string): void {
		this.#sweep();
		this.#bans.set(ip, Date.now() + constants.INBOUND_BAN_TIME);
	}

	public verify(ip: string, direction: Enums.P2P.Direction): Enums.P2P.CloseReason | undefined {
		if (direction === Enums.P2P.Direction.Inbound && this.#isBanned(ip)) {
			return Enums.P2P.CloseReason.Banned;
		}

		return undefined;
	}

	#isBanned(ip: string): boolean {
		const until = this.#bans.get(ip);

		return until !== undefined && until > Date.now();
	}

	#sweep(): void {
		const now = Date.now();
		for (const [ip, until] of this.#bans) {
			if (until <= now) {
				this.#bans.delete(ip);
			}
		}
	}
}
