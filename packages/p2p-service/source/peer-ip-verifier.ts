import type { Contracts } from "@mainsail/contracts";
import type { Interfaces } from "@mainsail/p2p-websocket";

import { Identifiers } from "@mainsail/constants";
import { inject, injectable, tagged } from "@mainsail/container";
import { CloseReason } from "@mainsail/p2p-websocket";
import { IpAddress, isBlacklisted, isWhitelisted } from "@mainsail/utils";

// The address rules of @mainsail/p2p (validate-ip plugin and PeerProcessor.validatePeerIp) that are ours
// to decide, run by the transport before every inbound handshake and every dial. Bans are kept and
// refused by the transport's own ban list, and the limit of peers per subnet is the transport's too,
// which counts connections. The old non-discovery mode is gone: a whitelist of the seeds does the same.
@injectable()
export class PeerIpVerifier implements Interfaces.ConnectionVerifier {
	@inject(Identifiers.ServiceProvider.Configuration)
	@tagged("plugin", "p2p-service")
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
