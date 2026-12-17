import type Hapi from "@hapi/hapi";

import Boom from "@hapi/boom";

type Options = {
	concurrent: number;
	queued: number;
};

type Waiter = (admitted: boolean) => void;

const slot = "request-queue";

const isQueued = (request: Hapi.Request): boolean => request.route.settings.plugins?.["requestQueue"]?.enabled === true;

const payloadSize = (request: Hapi.Request): { maxBytes: number; size: number } => {
	const maxBytes = request.route.settings.payload?.maxBytes ?? 0;
	const length = Number(request.headers["content-length"]);

	return { maxBytes, size: length < maxBytes ? length : maxBytes };
};

export const requestQueue = {
	name: "request-queue",
	once: true,
	async register(server: Hapi.Server, options: Options): Promise<void> {
		if (options.concurrent === 0) {
			return;
		}

		const { payload, statusCode } = Boom.tooManyRequests("Too many concurrent requests").output;
		const waiting = new Set<Waiter>();
		let active = 0;
		let waitingBytes = 0;

		const refuse = (h: Hapi.ResponseToolkit): Hapi.ResponseObject =>
			h.response(payload).code(statusCode).takeover();

		const canWait = (maxBytes: number, size: number): boolean =>
			waiting.size < options.queued && (size === 0 || waitingBytes + size <= options.concurrent * maxBytes);

		const wait = (request: Hapi.Request, size: number): Promise<boolean> =>
			new Promise((resolve) => {
				const waiter: Waiter = (admitted) => {
					waitingBytes -= size;
					request.plugins[slot] = admitted || undefined;
					resolve(admitted);
				};

				waiting.add(waiter);
				waitingBytes += size;
				request.plugins[slot] = waiter;
				request.raw.res.once("close", () => waiting.delete(waiter) && waiter(false));
			});

		server.ext({
			method: (request: Hapi.Request, h: Hapi.ResponseToolkit) => {
				if (!isQueued(request)) {
					return h.continue;
				}

				const { maxBytes, size } = payloadSize(request);

				if (active >= options.concurrent && !canWait(maxBytes, size)) {
					return refuse(h);
				}

				return h.continue;
			},
			type: "onPreAuth",
		});

		server.ext({
			method: async (request: Hapi.Request, h: Hapi.ResponseToolkit) => {
				if (!isQueued(request)) {
					return h.continue;
				}

				if (active < options.concurrent) {
					active++;
					request.plugins[slot] = true;

					return h.continue;
				}

				const { maxBytes, size } = payloadSize(request);

				if (!canWait(maxBytes, size)) {
					return refuse(h);
				}

				return (await wait(request, size)) ? h.continue : h.close;
			},
			options: { before: "cost-rate-limit" },
			type: "onPreHandler",
		});

		server.events.on("response", (request: Hapi.Request) => {
			const state = request.plugins[slot] as Waiter | true | undefined;

			if (state === true) {
				const [next] = waiting;

				if (next) {
					waiting.delete(next);
					next(true);
				} else {
					active--;
				}
			} else if (state !== undefined) {
				waiting.delete(state);
				state(false);
			}
		});
	},
	version: "1.0.0",
};
