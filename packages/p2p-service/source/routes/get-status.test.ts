import { Identifiers, Units } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { Codecs } from "../codecs/index.js";
import { Schemas } from "../schemas/index.js";
import { GetStatus, GetStatusRoute } from "./get-status.js";

describe<{
	app: Application;
	route: GetStatusRoute;
	stateStore: any;
}>("GetStatusRoute", ({ it, assert, beforeEach }) => {
	const network = {
		client: { explorer: "explorer.thechain.com", symbol: "TCH", token: "TCHAIN" },
		name: "thechain",
		nethash: "nethash",
		pubKeyHash: 30,
	};

	beforeEach((context) => {
		context.stateStore = { getLastBlock: () => ({ hash: "a".repeat(64), number: 7 }) };

		context.app = new Application();
		context.app.bind(Identifiers.State.Store).toConstantValue(context.stateStore);
		context.app.bind(Identifiers.Cryptography.Configuration).toConstantValue({ getNetwork: () => network });
		context.app.rebind(Identifiers.Config.Repository).toConstantValue({
			get: () => [{ package: "@mainsail/api-http" }, { package: "@mainsail/p2p-websocket" }],
		});
		context.app.rebind(Identifiers.ServiceProvider.Repository).toConstantValue({
			get: (name: string) => ({
				config: () => ({ all: () => ({ enabled: true, server: { http: { port: 4003 } } }) }),
				name: () => name,
			}),
		});

		context.route = context.app.resolve(GetStatusRoute);
	});

	it("should be the route its definition describes", ({ route }) => {
		assert.equal(route.path, "getStatus");
		assert.is(route.codec, Codecs.getStatus);
		assert.is(route.schema, Schemas.getStatus);
		assert.equal(route.maxPayload, { request: Units.KILOBYTE, response: 16 * Units.KILOBYTE });
		assert.equal(route.maxConcurrentRequests, 2);
		assert.equal(route.maxQueuedRequests, 1);
		assert.equal(GetStatus.path, route.path);
	});

	it("should answer with our network, the plugins others may reach and our last block", async ({ route }) => {
		assert.equal(await route.handle(), {
			config: {
				network: {
					explorer: "explorer.thechain.com",
					name: "thechain",
					nethash: "nethash",
					token: { name: "TCHAIN", symbol: "TCH" },
					version: 30,
				},
				// The transport is not a plugin a peer is told about.
				plugins: { "@mainsail/api-http": { enabled: true, port: 4003 } },
			},
			state: { blockHash: "a".repeat(64), blockNumber: 7 },
		});
	});

	it("should answer with the last block as it is when asked", async ({ route, stateStore }) => {
		stateStore.getLastBlock = () => ({ hash: "b".repeat(64), number: 8 });

		const { state } = await route.handle();

		assert.equal(state, { blockHash: "b".repeat(64), blockNumber: 8 });
	});
});
