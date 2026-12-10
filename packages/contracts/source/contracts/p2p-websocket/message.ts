import type { Enums } from "@mainsail/constants";

export type HelloMessage = { type: "hello"; protocolVersion: number; version: string };
export type RejectMessage = { type: "reject"; reason: Enums.P2P.CloseReason };
export type RequestMessage = { type: "request"; id: number; path: string; payload: Buffer };
export type ResponseMessage = { type: "response"; id: number; statusCode: number; payload: Buffer };

export type Message = HelloMessage | RejectMessage | RequestMessage | ResponseMessage;
