import type { Enums } from "@mainsail/constants";
import type { Server as HttpServer } from "http";
import type { Server as HttpsServer } from "https";

import type { Connection } from "./connection.js";

export interface Server {
	initialize(): void;
	boot(): Promise<void>;
	dispose(): Promise<void>;
}

export interface Listener {
	readonly state: Enums.P2P.ListenerState;

	onConnection?: (connection: Connection) => void;

	initialize(server: HttpServer | HttpsServer): void;
	start(): void;
	stop(): Promise<void>;
}

export interface Dialer {
	onConnection?: (connection: Connection) => void;

	dial(url: string): Promise<void>;
}
