import type { Contracts } from "@mainsail/contracts";

import { Enums } from "@mainsail/constants";
import { injectable } from "@mainsail/container";

// Live connections keyed by remote address, one per address. Register a connection as soon as
// it is accepted or dialed (before its handshake) so a second socket from the same address is
// refused while the first one is still being set up.
@injectable()
export class ConnectionRepository implements Contracts.P2PWebSocket.ConnectionRepository {
	readonly #connections = new Map<string, Contracts.P2PWebSocket.Connection>();

	public add(connection: Contracts.P2PWebSocket.Connection): void {
		this.#connections.set(connection.remoteAddress, connection);
	}

	public remove(connection: Contracts.P2PWebSocket.Connection): void {
		if (this.#connections.get(connection.remoteAddress) === connection) {
			this.#connections.delete(connection.remoteAddress);
		}
	}

	public has(ip: string): boolean {
		return this.#connections.has(ip);
	}

	public get(ip: string): Contracts.P2PWebSocket.Connection | undefined {
		return this.#connections.get(ip);
	}

	public all(): Contracts.P2PWebSocket.Connection[] {
		return [...this.#connections.values()];
	}

	public get size(): number {
		return this.#connections.size;
	}

	// First connection to an address wins; see the crossed-dial note in the package docs.
	public verify(ip: string): Enums.P2P.CloseReason | undefined {
		return this.has(ip) ? Enums.P2P.CloseReason.DuplicatePeer : undefined;
	}
}
