export interface Codec<TRequest, TResponse> {
	request: {
		serialize: (data: TRequest) => Buffer;
		deserialize: (payload: Buffer) => TRequest;
	};
	response: {
		serialize: (data: TResponse) => Buffer;
		deserialize: (payload: Buffer) => TResponse;
	};
}

export interface RequestLimits {
	readonly maxConcurrentRequests: number;
	readonly maxQueuedRequests: number;
}

export interface PayloadLimits {
	readonly request: number;
	readonly response: number;
}

export type Schema = Record<string, unknown>;

export interface RouteSchema {
	readonly request: Schema;
	readonly response: Schema;
}

export interface RouteDefinition<TRequest, TResponse> {
	readonly path: string;
	readonly codec: Codec<TRequest, TResponse>;
	readonly maxPayload: PayloadLimits;
	readonly maxConcurrentRequests: number;
	readonly maxQueuedRequests: number;
	readonly schema: RouteSchema;
}

export interface SendOptions {
	readonly timeout?: number;
}
