import type { Enums } from "@mainsail/constants";

import { Exception } from "./base.js";

export class InvalidApiNodeUrlError extends Exception {
	public constructor(url: string) {
		super(`Invalid API Node url: ${url}`);
	}
}

// A failure of a connection of the p2p transport, or of a request on it for a reason of the connection.
// Not an Exception: it carries the error it was caused by.
export class ConnectionError extends Error {
	public constructor(
		public readonly reason: Enums.P2P.CloseReason,
		message: string,
		options?: { cause?: unknown },
	) {
		super(message, options);
		this.name = "ConnectionError";
	}
}

// Thrown by the router, a route or a middleware step of the p2p transport to answer with a status code
// other than 200. With `closeReason` the request was the peer's fault and the connection is closed as well.
export class RequestError extends Error {
	public readonly closeReason?: Enums.P2P.CloseReason;

	public constructor(
		public readonly statusCode: number,
		message: string,
		options?: { cause?: unknown; closeReason?: Enums.P2P.CloseReason },
	) {
		super(message, { cause: options?.cause });
		this.name = "RequestError";
		this.closeReason = options?.closeReason;
	}
}
