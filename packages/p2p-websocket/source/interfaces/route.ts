import type { Contracts } from "@mainsail/contracts";

// Client side of a route: runs the send middleware and hands back the decoded response.
export interface RouteSender {
	send<TRequest, TResponse>(
		connection: Contracts.P2PWebSocket.Connection,
		route: Contracts.P2PWebSocket.RouteDefinition<TRequest, TResponse>,
		data: TRequest,
		options?: Contracts.P2PWebSocket.SendOptions,
	): Promise<TResponse>;
}

// What a connection needs from the router: the route of a path, for its limits.
export interface RouteLookup {
	get(path: string): Contracts.P2PWebSocket.Route<unknown, unknown> | undefined;
}
