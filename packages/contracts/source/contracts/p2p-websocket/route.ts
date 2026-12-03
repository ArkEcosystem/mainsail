import type { RouteDefinition, SendOptions } from "./codec.js";
import type { Connection } from "./connection.js";

export interface Route<TRequest, TResponse> extends RouteDefinition<TRequest, TResponse> {
	handle(connection: Connection, data: TRequest): Promise<TResponse>;
}

export interface RouteSender {
	send<TRequest, TResponse>(
		connection: Connection,
		route: RouteDefinition<TRequest, TResponse>,
		data: TRequest,
		options?: SendOptions,
	): Promise<TResponse>;
}

export interface RouteLookup {
	get(path: string): Route<unknown, unknown> | undefined;
}
