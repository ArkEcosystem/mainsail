import type { Enums } from "@mainsail/constants";

import type { Connection } from "./connection.js";
import type { Route } from "./route.js";

// The one object the p2p layer talks to: the transport's lifecycle, its routes, its connections and
// its bans. Connections reach the caller only through `onConnection`, never before their handshake
// is done.
export interface Service {
	// Lifecycle

	initialize(): void;
	boot(): Promise<void>;
	dispose(): Promise<void>;

	// Routes

	// Register before boot(); a request for an unknown path ends the connection.
	registerRoute<TRequest, TResponse>(route: Route<TRequest, TResponse>): void;

	// Connections

	// Fires for every connection, inbound or outbound, once its handshake has completed.
	set onConnection(handler: ((connection: Connection) => void) | undefined);

	// Resolves once the connection is open and `onConnection` has been called; rejects on failure.
	dial(url: string): Promise<void>;
	// Graceful close of the connection to an address, if there is one.
	disconnect(ip: string): Promise<void>;
	// Immediate close, for when waiting for the peer's closing handshake is not worth it.
	terminate(ip: string, reason?: Enums.P2P.CloseReason): void;

	// Bans

	ban(ip: string, until: number): void;
	isBanned(ip: string): boolean;
	bans(): { ip: string; until: number }[];
}
