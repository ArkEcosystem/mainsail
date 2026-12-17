import type Hapi from "@hapi/hapi";

import Boom from "@hapi/boom";

type Options = {
	concurrent: number;
	queued: number;
};

type Waiter = (admitted: boolean) => void;

const slot = "request-queue";

const isQueued = (request: Hapi.Request): boolean => request.route.settings.plugins?.["requestQueue"]?.enabled === true;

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

		const refuse = (h: Hapi.ResponseToolkit): Hapi.ResponseObject =>
			h.response(payload).code(statusCode).takeover();

		const canWait = (): boolean => waiting.size < options.queued;

		const wait = (request: Hapi.Request): Promise<boolean> =>
			new Promise((resolve) => {
				const waiter: Waiter = (admitted) => {
					request.plugins[slot] = admitted || undefined;
					resolve(admitted);
				};

				waiting.add(waiter);
				request.plugins[slot] = waiter;
				request.raw.res.once("close", () => waiting.delete(waiter) && waiter(false));
			});

		server.ext({
			method: (request: Hapi.Request, h: Hapi.ResponseToolkit) => {
				if (!isQueued(request)) {
					return h.continue;
				}

				if (active >= options.concurrent && !canWait()) {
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

				if (!canWait()) {
					return refuse(h);
				}

				return (await wait(request)) ? h.continue : h.close;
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
