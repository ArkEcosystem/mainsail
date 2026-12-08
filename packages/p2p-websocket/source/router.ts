import type { Contracts } from "@mainsail/contracts";

import { Enums, Identifiers } from "@mainsail/constants";
import { inject, injectable, multiInject, optional } from "@mainsail/container";
import { RequestError } from "@mainsail/exceptions";
import { ensureError } from "@mainsail/utils";

// Maps request paths to routes and runs each request through the middleware chain. Middleware is
// bound under Identifiers.P2P.WebSocket.ReceiveMiddleware; routes are registered by the package that
// owns them when it boots, since they depend on services (consensus) that depend on the transport.
@injectable()
export class Router implements Contracts.P2PWebSocket.Router {
	@inject(Identifiers.P2P.WebSocket.Logger)
	private readonly logger!: Contracts.Kernel.Logger;

	@multiInject(Identifiers.P2P.WebSocket.ReceiveMiddleware)
	@optional()
	private readonly middleware: Contracts.P2PWebSocket.ReceiveMiddleware[] = [];

	readonly #byPath = new Map<string, Contracts.P2PWebSocket.Route<unknown, unknown>>();

	public register(route: Contracts.P2PWebSocket.Route<unknown, unknown>): void {
		if (this.#byPath.has(route.path)) {
			throw new Error(`Duplicate route: ${route.path}`);
		}

		this.#byPath.set(route.path, route);
	}

	public get paths(): string[] {
		return [...this.#byPath.keys()];
	}

	// The routes are the shared protocol: what we serve is also what we send, so the sending side reads
	// a route's limits here.
	public get(path: string): Contracts.P2PWebSocket.Route<unknown, unknown> | undefined {
		return this.#byPath.get(path);
	}

	public async handle(
		connection: Contracts.P2PWebSocket.Connection,
		path: string,
		payload: Buffer,
	): Promise<Contracts.P2PWebSocket.Response> {
		try {
			// The paths are part of the protocol both sides share (see PROTOCOL_VERSION), so a request for a
			// path we do not have comes from something that is not a peer of ours. The path is the peer's
			// and may hold anything; quoted, it stays within the line it is logged on and the reason it is
			// banned for.
			const route = this.#byPath.get(path);
			if (!route) {
				throw new RequestError(404, `Unknown route ${JSON.stringify(path)}`, {
					closeReason: Enums.P2P.CloseReason.ProtocolError,
				});
			}

			// Checked before the middleware so an oversized request is never decoded or handled.
			if (payload.length > route.maxPayload.request) {
				throw new RequestError(
					413,
					`${path} request of ${payload.length} bytes exceeds ${route.maxPayload.request}`,
					{
						closeReason: Enums.P2P.CloseReason.PayloadTooLarge,
					},
				);
			}

			const context: Contracts.P2PWebSocket.ReceiveContext = {
				connection,
				request: { payload },
				response: {},
				route,
			};

			return await this.#run(context);
		} catch (rawError) {
			const error = ensureError(rawError);
			const statusCode = error instanceof RequestError ? error.statusCode : 500;
			this.logger.debug(
				`${JSON.stringify(path)} from ${connection.remoteAddress} failed (${statusCode}): ${error.message}`,
				"p2p",
			);

			// The peer knew the rules it broke; the owner sees the reason on close.
			if (error instanceof RequestError && error.closeReason) {
				connection.terminate(error.closeReason, error);
			}

			return { payload: Buffer.alloc(0), statusCode };
		}
	}

	// Steps whose `before` completed get their `finally`, in reverse, even when a later step or the route
	// threw. A step that fails to tidy up keeps no other step from it and does not change what the
	// request came to.
	async #run(context: Contracts.P2PWebSocket.ReceiveContext): Promise<Contracts.P2PWebSocket.Response> {
		const started: Contracts.P2PWebSocket.ReceiveMiddleware[] = [];

		try {
			for (const step of this.middleware) {
				await step.before?.(context);
				started.push(step);
			}

			context.response.data = await context.route.handle(context.connection, context.request.data);

			for (const step of [...this.middleware].reverse()) {
				await step.after?.(context);
			}

			if (!context.response.payload) {
				throw new Error(
					`No middleware encoded the ${context.route.path} response; is the codec middleware registered?`,
				);
			}

			return { payload: context.response.payload, statusCode: 200 };
		} finally {
			for (const step of started.reverse()) {
				try {
					await step.finally?.(context);
				} catch (rawError) {
					this.logger.error(
						`A finally step of ${context.route.path} failed: ${ensureError(rawError).message}`,
						"p2p",
					);
				}
			}
		}
	}
}
