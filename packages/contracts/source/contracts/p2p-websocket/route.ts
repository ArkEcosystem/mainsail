import type { RouteDefinition } from "./codec.js";
import type { Connection } from "./connection.js";

// One request path. The codec middleware decodes the request and encodes the response, so the
// handler works with objects only. A non-200 answer is a thrown RequestError.
export interface Route<TRequest, TResponse> extends RouteDefinition<TRequest, TResponse> {
	handle(connection: Connection, data: TRequest): Promise<TResponse>;
}
