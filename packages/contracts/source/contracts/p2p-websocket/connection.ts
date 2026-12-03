import type { Enums } from "@mainsail/constants";
import type WebSocket from "ws";

import type { RouteDefinition, SendOptions } from "./codec.js";

export type Response = { statusCode: number; payload: Buffer };

export type RequestHandler = (path: string, payload: Buffer) => Promise<Response>;

export interface Connection {
	readonly direction: Enums.P2P.Direction;
	readonly remoteAddress: string;
	readonly remoteVersion: string | undefined;
	readonly state: Enums.P2P.ConnectionState;

	onRequest?: RequestHandler;

	open(): Promise<void>;
	reject(reason: Enums.P2P.CloseReason): void;

	send<TRequest, TResponse>(
		route: RouteDefinition<TRequest, TResponse>,
		data: TRequest,
		options?: SendOptions,
	): Promise<TResponse>;
	request(path: string, payload: Buffer, options?: SendOptions): Promise<Response>;

	close(reason?: Enums.P2P.CloseReason): Promise<void>;
	terminate(reason: Enums.P2P.CloseReason, error?: Error): void;
	onClose(listener: (reason: Enums.P2P.CloseReason, error?: Error) => void): void;
}

export type ConnectionOptions = {
	direction: Enums.P2P.Direction;
	remoteAddress: string;
};

export type ConnectionFactory = (ws: WebSocket, options: ConnectionOptions) => Connection;
