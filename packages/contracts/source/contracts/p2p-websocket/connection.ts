import type { Enums } from "@mainsail/constants";

import type { RouteDefinition, SendOptions } from "./codec.js";

export type Response = { statusCode: number; payload: Buffer };

// Answers requests from the peer; set by the transport. Throwing yields a 500 with an empty payload.
export type RequestHandler = (path: string, payload: Buffer) => Promise<Response>;

// The public surface of a live connection, as routes, middleware and the p2p layer see it.
export interface Connection {
	readonly direction: Enums.P2P.Direction;
	readonly remoteAddress: string;
	// The version of its software the peer named in its hello; not known before the handshake is done.
	readonly remoteVersion: string | undefined;
	readonly state: Enums.P2P.ConnectionState;

	// Answers requests from the peer; set by the transport when the connection is created.
	onRequest?: RequestHandler;

	// Transport lifecycle: runs the handshake, or refuses the socket with a reason the peer gets to see.
	open(): Promise<void>;
	reject(reason: Enums.P2P.CloseReason): void;

	// Typed request through the send middleware.
	send<TRequest, TResponse>(
		route: RouteDefinition<TRequest, TResponse>,
		data: TRequest,
		options?: SendOptions,
	): Promise<TResponse>;
	// Raw request: sends a frame and resolves with the peer's response, or rejects on timeout or close.
	request(path: string, payload: Buffer, options?: SendOptions): Promise<Response>;

	// Graceful close; resolves once the socket has closed. Idempotent.
	close(reason?: Enums.P2P.CloseReason): Promise<void>;
	// Immediate close without the closing handshake.
	terminate(reason: Enums.P2P.CloseReason, error?: Error): void;
	// Several owners may listen; listeners run in registration order, once.
	onClose(listener: (reason: Enums.P2P.CloseReason, error?: Error) => void): void;
}
