import type { Contracts } from "@mainsail/contracts";

import { Identifiers } from "@mainsail/constants";
import { inject, injectable, optional, tagged } from "@mainsail/container";
import { IpAddress } from "@mainsail/utils";

import type { ConnectionRepository } from "./connection-repository.js";
import type { ConnectionVerifier, SubnetLimitExemption } from "./interfaces/index.js";

import { CloseReason } from "./enums.js";

// Bounds the connections with one /24 subnet, in both directions together, so that a single network
// cannot take most of our peer slots. The repository holds a connection from the moment it is accepted
// or dialed, so sockets still in their handshake count too: connections from one subnet opened side by
// side cannot get past the limit together. An address may be exempt, which is for others to say; its
// connection still counts for the rest of its subnet. IPv6 addresses belong to no /24. A subnet at its
// limit is full for now, not refused for good: the answer tells a dialer to keep the address.
@injectable()
export class SubnetLimitVerifier implements ConnectionVerifier {
	@inject(Identifiers.ServiceProvider.Configuration)
	@tagged("plugin", "p2p-websocket")
	private readonly configuration!: Contracts.Kernel.PluginConfiguration;

	@inject(Identifiers.P2P.WebSocket.Connection.Repository)
	private readonly repository!: ConnectionRepository;

	@inject(Identifiers.P2P.WebSocket.Connection.SubnetLimitExemption)
	@optional()
	private readonly subnetLimitExemption?: SubnetLimitExemption;

	@inject(Identifiers.P2P.WebSocket.Logger)
	private readonly logger!: Contracts.Kernel.Logger;

	public verify(ip: string): CloseReason | undefined {
		const subnet = this.#subnet(ip);
		if (subnet === undefined || this.subnetLimitExemption?.isExempt(ip)) {
			return undefined;
		}

		const limit = this.configuration.getRequired<number>("server.maxSameSubnetConnections");
		const connections = this.repository
			.all()
			.filter((connection) => this.#subnet(connection.remoteAddress) === subnet);

		if (connections.length < limit) {
			return undefined;
		}

		this.logger.debug(`Refused ${ip}: already ${limit} connections with the subnet ${subnet}.0/24`, "p2p");

		return CloseReason.Full;
	}

	// The first three numbers of an IPv4 address.
	#subnet(ip: string): string | undefined {
		return IpAddress.isIPv6Address(ip) ? undefined : ip.slice(0, ip.lastIndexOf("."));
	}
}
