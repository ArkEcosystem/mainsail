import type { Enums } from "@mainsail/constants";

import type { RequestLimits } from "./codec.js";
import type { HelloMessage, Message } from "./message.js";

export type ConnectionFailure = Error & { readonly reason: Enums.P2P.CloseReason };

export type HandshakeOptions = {
	direction: Enums.P2P.Direction;
	version: string;
	isValidVersion: (version: string) => boolean;
	send: (message: Message) => void;
	reject: (reason: Enums.P2P.CloseReason) => void;
	open: (hello: HelloMessage) => void;
	fail: (error: ConnectionFailure) => void;
};

export type HeartbeatOptions = {
	direction: Enums.P2P.Direction;
	ping: () => void;
	fail: (error: ConnectionFailure) => void;
};

export type RequestLimitsLookup = (path: string) => RequestLimits | undefined;

export type ResponseSender = (frame: Buffer, written: () => void) => void;
