import type { Enums } from "@mainsail/constants";
import type { Contracts } from "@mainsail/contracts";
import type WebSocket from "ws";

export type ConnectionOptions = {
	direction: Enums.P2P.Direction;
	remoteAddress: string;
};

// Creates a connection around an accepted or dialed socket; bound under Identifiers.P2P.WebSocket.Connection.Factory.
export type ConnectionFactory = (ws: WebSocket, options: ConnectionOptions) => Contracts.P2PWebSocket.Connection;
