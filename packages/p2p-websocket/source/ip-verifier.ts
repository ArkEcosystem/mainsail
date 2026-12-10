import type { Contracts } from "@mainsail/contracts";

import { Enums, Identifiers } from "@mainsail/constants";
import { inject, injectable, tagged } from "@mainsail/container";
import { IpAddress, isBlacklisted, isWhitelisted } from "@mainsail/utils";

// The addresses we connect with at all: public ones, on the whitelist and not on the blacklist. Both
// lists are settings; an address we banned ourselves is kept and refused by the ban list. A whitelist of
// the seeds alone keeps the node among them.
@injectable()
export class IpVerifier implements Contracts.P2PWebSocket.ConnectionVerifier {
	@inject(Identifiers.ServiceProvider.Configuration)
	@tagged("plugin", "p2p-websocket")
	private readonly configuration!: Contracts.Kernel.PluginConfiguration;

	public verify(ip: string): Enums.P2P.CloseReason | undefined {
		if (!IpAddress.isValidPeerIp(ip)) {
			return Enums.P2P.CloseReason.Rejected;
		}

		if (!isWhitelisted(this.configuration.getRequired<string[]>("whitelist"), ip)) {
			return Enums.P2P.CloseReason.Rejected;
		}

		if (isBlacklisted(this.configuration.getRequired<string[]>("blacklist"), ip)) {
			return Enums.P2P.CloseReason.Rejected;
		}

		return undefined;
	}
}
