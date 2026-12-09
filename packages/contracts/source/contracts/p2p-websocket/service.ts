import type { Enums } from "@mainsail/constants";

import type { Connection } from "./connection.js";
import type { Route } from "./route.js";

export interface Service {
	initialize(): void;
	boot(): Promise<void>;
	dispose(): Promise<void>;

	registerRoute<TRequest, TResponse>(route: Route<TRequest, TResponse>): void;

	set onConnection(handler: ((connection: Connection) => void) | undefined);

	dial(url: string): Promise<void>;
	disconnect(ip: string): Promise<void>;
	terminate(ip: string, reason?: Enums.P2P.CloseReason): void;

	ban(ip: string, until: number): void;
	isBanned(ip: string): boolean;
	bans(): { ip: string; until: number }[];
	banInbound(ip: string): void;
}
