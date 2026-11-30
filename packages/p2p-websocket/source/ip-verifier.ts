import type { Contracts } from "@mainsail/contracts";

import { Identifiers } from "@mainsail/constants";
import { inject, injectable, tagged } from "@mainsail/container";
import { IpAddress, isBlacklisted, isWhitelisted } from "@mainsail/utils";

import type { ConnectionVerifier } from "./interfaces/index.js";

import { CloseReason } from "./enums.js";

// The addresses we connect with at all: public ones, on the whitelist and not on the blacklist. Both
// lists are settings; an address we banned ourselves is kept and refused by the ban list. A whitelist of
// the seeds alone keeps the node among them.
@injectable()
export class IpVerifier implements ConnectionVerifier {
	@inject(Identifiers.ServiceProvider.Configuration)
	@tagged("plugin", "p2p-websocket")
	private readonly configuration!: Contracts.Kernel.PluginConfiguration;

	public verify(ip: string): CloseReason | undefined {
		if (!IpAddress.isValidPeerIp(ip)) {
			return CloseReason.Rejected;
		}

		if (!isWhitelisted(this.configuration.getRequired<string[]>("whitelist"), ip)) {
			return CloseReason.Rejected;
		}

		if (isBlacklisted(this.configuration.getRequired<string[]>("blacklist"), ip)) {
			return CloseReason.Rejected;
		}

		return undefined;
	}
}
