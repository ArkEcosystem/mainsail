// The limits of a route the transport holds requests to; see Contracts.P2PWebSocket.RouteDefinition.
export interface RequestLimits {
	readonly maxConcurrentRequests: number;
	readonly maxQueuedRequests: number;
}
