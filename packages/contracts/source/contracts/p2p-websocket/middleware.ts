import type { RouteDefinition, SendOptions } from "./codec.js";
import type { Connection } from "./connection.js";
import type { Route } from "./route.js";

export interface ReceiveContext {
	readonly connection: Connection;
	readonly route: Route<unknown, unknown>;
	readonly request: { readonly payload: Buffer; data?: unknown };
	readonly response: { payload?: Buffer; data?: unknown };
}

export interface ReceiveMiddleware {
	before?(context: ReceiveContext): Promise<void>;
	after?(context: ReceiveContext): Promise<void>;
	finally?(context: ReceiveContext): Promise<void>;
}

export interface SendContext {
	readonly connection: Connection;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	readonly route: RouteDefinition<any, any>;
	readonly request: { data: unknown; payload?: Buffer };
	readonly response: { statusCode: number; payload: Buffer; data?: unknown };
	readonly options: SendOptions;
}

export interface SendMiddleware {
	before?(context: SendContext): Promise<void>;
	after?(context: SendContext): Promise<void>;
	finally?(context: SendContext): Promise<void>;
}
