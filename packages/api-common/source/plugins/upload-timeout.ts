import type Hapi from "@hapi/hapi";

const timer = "upload-timeout";

export const uploadTimeout = {
	name: "upload-timeout",
	once: true,
	async register(server: Hapi.Server): Promise<void> {
		const stop = (request: Hapi.Request): void =>
			clearTimeout(request.plugins[timer] as NodeJS.Timeout | undefined);

		server.ext({
			method: (request: Hapi.Request, h: Hapi.ResponseToolkit) => {
				const timeout = request.route.settings.payload?.timeout;

				if (timeout) {
					request.plugins[timer] = setTimeout(() => request.raw.req.destroy(), timeout).unref();
				}

				return h.continue;
			},
			type: "onPreAuth",
		});

		server.ext({
			method: (request: Hapi.Request, h: Hapi.ResponseToolkit) => {
				stop(request);

				return h.continue;
			},
			type: "onPostAuth",
		});

		server.events.on("response", stop);
	},
	version: "1.0.0",
};
