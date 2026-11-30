import type { Contracts } from "@mainsail/contracts";

import { Application } from "@mainsail/kernel";

export const Builder = {
	async buildApplication(context?: {
		flags: Contracts.Types.JsonObject;
		plugins: Contracts.Types.JsonObject;
	}): Promise<Contracts.Kernel.Application> {
		const app: Contracts.Kernel.Application = new Application();

		if (context) {
			await app.bootstrap({
				flags: context.flags,
				plugins: context.plugins,
			});

			await app.boot();
		}

		return app;
	},
};
