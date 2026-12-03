import type { Contracts } from "@mainsail/contracts";

import { Identifiers } from "@mainsail/constants";
import { inject, injectable, multiInject, optional } from "@mainsail/container";
import { RequestError } from "@mainsail/exceptions";
import { ensureError } from "@mainsail/utils";

import type { RouteSender } from "./interfaces/index.js";

// Typed client side of a route: runs the send middleware, sends the frame and hands back the
// decoded response. A non-200 answer becomes a RequestError with that status code.
@injectable()
export class Sender implements RouteSender {
	@inject(Identifiers.P2P.WebSocket.Logger)
	private readonly logger!: Contracts.Kernel.Logger;

	@multiInject(Identifiers.P2P.WebSocket.SendMiddleware)
	@optional()
	private readonly middleware: Contracts.P2PWebSocket.SendMiddleware[] = [];

	public async send<TRequest, TResponse>(
		connection: Contracts.P2PWebSocket.Connection,
		route: Contracts.P2PWebSocket.RouteDefinition<TRequest, TResponse>,
		data: TRequest,
		options: Contracts.P2PWebSocket.SendOptions = {},
	): Promise<TResponse> {
		const context: Contracts.P2PWebSocket.SendContext = {
			connection,
			options,
			request: { data },
			response: { payload: Buffer.alloc(0), statusCode: 0 },
			route,
		};

		const started: Contracts.P2PWebSocket.SendMiddleware[] = [];

		try {
			// Reverse: the codec is bound first and must encode last, after the other steps shaped the data.
			for (const step of [...this.middleware].reverse()) {
				await step.before?.(context);
				started.push(step);
			}

			if (!context.request.payload) {
				throw new Error(`No middleware encoded the ${route.path} request; is the codec middleware registered?`);
			}

			const response = await connection.request(route.path, context.request.payload, context.options);
			context.response.statusCode = response.statusCode;
			context.response.payload = response.payload;

			if (response.statusCode !== 200) {
				throw new RequestError(
					response.statusCode,
					`${route.path} to ${connection.remoteAddress} answered ${response.statusCode}`,
				);
			}

			if (response.payload.length > route.maxPayload.response) {
				throw new Error(
					`${route.path} response from ${connection.remoteAddress} is ${response.payload.length} bytes, more than the ${route.maxPayload.response} allowed`,
				);
			}

			for (const step of this.middleware) {
				await step.after?.(context);
			}

			return context.response.data as TResponse;
		} finally {
			// Steps whose `before` completed get their `finally`, whether the request succeeded or not. A step
			// that fails to tidy up keeps no other step from it and does not change what the request came to.
			for (const step of started.reverse()) {
				try {
					await step.finally?.(context);
				} catch (rawError) {
					this.logger.error(
						`A finally step of ${route.path} failed: ${ensureError(rawError).message}`,
						"p2p",
					);
				}
			}
		}
	}
}
