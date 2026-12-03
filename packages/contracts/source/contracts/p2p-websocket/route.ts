import type { RouteDefinition } from "./codec.js";
import type { Connection } from "./connection.js";

export interface Route<TRequest, TResponse> extends RouteDefinition<TRequest, TResponse> {
	handle(connection: Connection, data: TRequest): Promise<TResponse>;
}
