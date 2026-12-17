import type { Plugin, ServerInjectResponse } from "@hapi/hapi";

import { describe } from "@mainsail/test-runner";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";

import { makeTransaction } from "../../test/fixtures/transactions";
import { bootstrapServer, makeConfiguration } from "../../test/helpers/server";
import { Server } from "../server";
import { ServiceProvider } from "../service-provider";

const holdFirstRead = async (server: Server) => {
	let held = false;
	let release!: () => void;
	const released = new Promise<void>((resolve) => (release = resolve));

	const plugin: Plugin<unknown> = {
		name: "hold-first-read",
		register: (hapi) =>
			hapi.ext("onPostHandler", async (request, h) => {
				if (!held && request.method === "get" && request.path.startsWith("/api/transactions/unconfirmed")) {
					held = true;
					await released;
				}

				return h.continue;
			}),
	};

	await server.registerPlugins([{ plugin }]);

	const waitForHeld = async () => {
		const startedAt = Date.now();

		while (!held) {
			if (Date.now() - startedAt > 1000) {
				throw new Error("No read was held");
			}

			await new Promise((resolve) => setImmediate(resolve));
		}
	};

	return { release, waitForHeld };
};

const limitTransactions = (points: number) => {
	const limited = makeConfiguration();
	limited.plugins.rateLimit.enabled = true;
	limited.plugins.transactionRateLimit.points = points;

	return limited;
};

const post = (server: Server, count: number, headers = {}) =>
	server.inject({
		headers,
		method: "POST",
		payload: { transactions: Array.from({ length: count }, () => "aa") },
		url: "/api/transactions",
	});

const transactionBudget = (response: ServerInjectResponse) => ({
	limit: response.headers["x-transactionratelimit-limit"],
	remaining: response.headers["x-transactionratelimit-remaining"],
	reset: response.headers["x-transactionratelimit-reset"],
});

describe<{
	server: Server;
	serviceProvider: ServiceProvider;
	processor: { process: (data: Buffer[]) => Promise<object> };
	transactions: ReturnType<typeof makeTransaction>[];
}>("Transactions routes", ({ it, assert, beforeEach, afterEach, clock, spy, stub }) => {
	beforeEach(async (context) => {
		context.transactions = [makeTransaction(1), makeTransaction(2)];

		context.processor = {
			process: async () => ({
				accept: ["0"],
				broadcast: ["0"],
				errors: undefined,
				excess: [],
				invalid: [],
			}),
		};

		const { server, serviceProvider } = await bootstrapServer(context);
		context.server = server;
		context.serviceProvider = serviceProvider;
	});

	afterEach(async ({ serviceProvider }) => {
		await serviceProvider.dispose();
	});

	it("POST /api/transactions - passes decoded buffers to the processor and returns its result", async ({
		server,
		processor,
	}) => {
		const process = stub(processor, "process").resolvedValue({
			accept: ["0"],
			broadcast: ["0"],
			errors: { "1": { message: "already in pool", type: "ERR_DUPLICATE" } },
			excess: [],
			invalid: ["1"],
		});

		const response = await server.inject({
			method: "POST",
			payload: { transactions: ["deadbeef", "c0ffee"] },
			url: "/api/transactions",
		});

		assert.is(response.statusCode, 200);
		assert.equal(JSON.parse(response.payload), {
			data: { accept: ["0"], broadcast: ["0"], excess: [], invalid: ["1"] },
			errors: { "1": { message: "already in pool", type: "ERR_DUPLICATE" } },
		});

		process.calledOnce();
		const buffers = process.getCallArgs(0)[0] as Buffer[];
		assert.equal(
			buffers.map((buffer) => buffer.toString("hex")),
			["deadbeef", "c0ffee"],
		);
	});

	it("POST /api/transactions - waits behind the submissions in progress and refuses the next with 429", async ({
		processor,
		transactions,
	}) => {
		const configuration = makeConfiguration();
		configuration.plugins.requestQueue = { concurrent: 1, queued: 1 };
		const { server, serviceProvider } = await bootstrapServer({ processor, transactions }, configuration);
		const finish: Array<() => void> = [];
		const result = await processor.process([]);
		const process = stub(processor, "process").callsFake(
			async () => new Promise((resolve) => finish.push(() => resolve(result))),
		);

		try {
			const first = post(server, 1);
			const second = post(server, 1);
			await new Promise((resolve) => setTimeout(resolve, 10));

			process.calledOnce();

			const refused = await server.inject({ method: "POST", payload: {}, url: "/api/transactions" });

			assert.is(refused.statusCode, 429);
			assert.equal(JSON.parse(refused.payload).message, "Too many concurrent requests");

			finish.shift()?.();
			assert.is((await first).statusCode, 200);
			await new Promise((resolve) => setTimeout(resolve, 10));

			process.calledTimes(2);

			finish.shift()?.();
			assert.is((await second).statusCode, 200);
		} finally {
			await serviceProvider.dispose();
		}
	});

	it("POST /api/transactions - refuses an encoded payload", async ({ processor, server }) => {
		const process = spy(processor, "process");

		for (const [encoding, encode] of [
			["gzip", gzipSync],
			["deflate", deflateSync],
			["br", brotliCompressSync],
		] as const) {
			const response = await server.inject({
				headers: { "content-encoding": encoding, "content-type": "application/json" },
				method: "POST",
				payload: encode(JSON.stringify({ transactions: ["deadbeef"] })),
				url: "/api/transactions",
			});

			assert.is(response.statusCode, 415);
		}

		process.neverCalled();
	});

	it("POST /api/transactions - omits the errors key when the processor reports none", async ({ server }) => {
		const response = await server.inject({
			method: "POST",
			payload: { transactions: ["deadbeef"] },
			url: "/api/transactions",
		});

		assert.is(response.statusCode, 200);

		const body = JSON.parse(response.payload);
		assert.equal(body, { data: { accept: ["0"], broadcast: ["0"], excess: [], invalid: [] } });
		assert.false("errors" in body);
	});

	it("POST /api/transactions - rejects a payload without transactions", async ({ server }) => {
		const response = await server.inject({ method: "POST", payload: {}, url: "/api/transactions" });

		assert.is(response.statusCode, 422);
		assert.true(JSON.parse(response.payload).message.includes('"transactions" is required'));
	});

	it("POST /api/transactions - rejects an empty transactions array", async ({ server }) => {
		const response = await server.inject({
			method: "POST",
			payload: { transactions: [] },
			url: "/api/transactions",
		});

		assert.is(response.statusCode, 422);
	});

	it("POST /api/transactions - rejects more transactions than allowed per request", async ({ server }) => {
		const response = await server.inject({
			method: "POST",
			payload: { transactions: ["aa", "bb", "cc"] },
			url: "/api/transactions",
		});

		assert.is(response.statusCode, 422);
	});

	it("POST /api/transactions - rejects transactions that are not hex", async ({ server }) => {
		const response = await server.inject({
			method: "POST",
			payload: { transactions: ["not-hex!"] },
			url: "/api/transactions",
		});

		assert.is(response.statusCode, 422);
	});

	it("POST /api/transactions - rejects a malformed json body", async ({ server }) => {
		const response = await server.inject({
			headers: { "content-type": "application/json" },
			method: "POST",
			payload: "{not-json",
			url: "/api/transactions",
		});

		assert.is(response.statusCode, 422);
	});

	it("POST /api/transactions - rejects a transaction above the byte limit", async ({ server }) => {
		// maxTransactionBytes is 1024, so a transaction may be at most 2048 hex characters.
		const response = await server.inject({
			method: "POST",
			payload: { transactions: ["aa".repeat(1025)] },
			url: "/api/transactions",
		});

		assert.is(response.statusCode, 422);
	});

	it("POST /api/transactions - rejects a payload above the size limit", async ({ server }) => {
		// The payload cap is 100 + maxTransactionsPerRequest * (maxTransactionBytes * 2 + 4) = 4204
		// bytes, enforced while reading the body, before any schema validation runs.
		const response = await server.inject({
			method: "POST",
			payload: { transactions: ["aa".repeat(2100)] },
			url: "/api/transactions",
		});

		assert.is(response.statusCode, 422);
	});

	it("POST /api/transactions - takes one transaction point per transaction and one request point per request", async ({
		processor,
		transactions,
	}) => {
		clock({ now: 1_000_000, toFake: ["Date", "performance"] });

		const { server, serviceProvider } = await bootstrapServer({ processor, transactions }, limitTransactions(3));
		const budget = { limit: "3", remaining: "1", reset: "Thu, 01 Jan 1970 00:17:40 GMT" };

		try {
			const accepted = await post(server, 2);

			assert.is(accepted.statusCode, 200);
			assert.is(accepted.headers["x-ratelimit-remaining"], "149");
			assert.equal(transactionBudget(accepted), budget);

			const refused = await post(server, 2);

			assert.is(refused.statusCode, 429);
			assert.is(refused.headers["x-ratelimit-remaining"], "148");
			assert.is(refused.headers["retry-after"], "60");
			assert.is(JSON.parse(refused.payload).message, "Too many transactions");
			assert.equal(transactionBudget(refused), budget);
		} finally {
			await serviceProvider.dispose();
		}
	});

	it("POST /api/transactions - refuses a batch over the transaction points left without charging or processing it", async ({
		processor,
		transactions,
	}) => {
		const { server, serviceProvider } = await bootstrapServer({ processor, transactions }, limitTransactions(3));
		const process = spy(processor, "process");

		try {
			assert.is((await post(server, 2)).statusCode, 200);
			assert.is((await post(server, 2)).statusCode, 429);
			assert.is((await post(server, 1)).statusCode, 200);
			assert.is((await post(server, 1)).statusCode, 429);

			process.calledTimes(2);
		} finally {
			await serviceProvider.dispose();
		}
	});

	it("POST /api/transactions - takes no transaction points for a payload that fails validation", async ({
		processor,
		transactions,
	}) => {
		const { server, serviceProvider } = await bootstrapServer({ processor, transactions }, limitTransactions(2));

		try {
			const invalid = await server.inject({
				method: "POST",
				payload: { transactions: ["aa", "not-hex!"] },
				url: "/api/transactions",
			});

			assert.is(invalid.statusCode, 422);
			assert.is((await post(server, 2)).statusCode, 200);
		} finally {
			await serviceProvider.dispose();
		}
	});

	it("POST /api/transactions - does not limit the transactions of an address the rate limit whitelists", async ({
		processor,
		transactions,
	}) => {
		const limited = limitTransactions(1);
		limited.plugins.rateLimit.whitelist = ["127.0.0.1"];

		const { server, serviceProvider } = await bootstrapServer({ processor, transactions }, limited);

		try {
			assert.is((await post(server, 2)).statusCode, 200);
			assert.is((await post(server, 2)).statusCode, 200);
		} finally {
			await serviceProvider.dispose();
		}
	});

	it("POST /api/transactions - counts the transactions per forwarded address behind a trusted proxy", async ({
		processor,
		transactions,
	}) => {
		const limited = limitTransactions(2);
		limited.plugins.trustProxy = true;

		const { server, serviceProvider } = await bootstrapServer({ processor, transactions }, limited);

		try {
			assert.is((await post(server, 2, { "x-forwarded-for": "1.1.1.1" })).statusCode, 200);
			assert.is((await post(server, 1, { "x-forwarded-for": "1.1.1.1" })).statusCode, 429);
			assert.is((await post(server, 2, { "x-forwarded-for": "2.2.2.2" })).statusCode, 200);
		} finally {
			await serviceProvider.dispose();
		}
	});

	it("POST /api/transactions - does not limit transactions while rate limiting is disabled", async ({
		processor,
		transactions,
	}) => {
		const limited = limitTransactions(1);
		limited.plugins.rateLimit.enabled = false;

		const { server, serviceProvider } = await bootstrapServer({ processor, transactions }, limited);

		try {
			assert.is((await post(server, 2)).statusCode, 200);
		} finally {
			await serviceProvider.dispose();
		}
	});

	it("POST /api/transactions - limits requests but not transactions while only the transaction rate limit is disabled", async ({
		processor,
		transactions,
	}) => {
		const limited = limitTransactions(1);
		limited.plugins.transactionRateLimit.enabled = false;

		const { server, serviceProvider } = await bootstrapServer({ processor, transactions }, limited);

		try {
			const response = await post(server, 2);

			assert.is(response.statusCode, 200);
			assert.is(response.headers["x-ratelimit-remaining"], "149");
			assert.equal(transactionBudget(response), { limit: undefined, remaining: undefined, reset: undefined });
		} finally {
			await serviceProvider.dispose();
		}
	});

	it("GET /api/transactions/unconfirmed - answers while the transaction points are used up", async ({
		processor,
		transactions,
	}) => {
		const { server, serviceProvider } = await bootstrapServer({ processor, transactions }, limitTransactions(1));

		try {
			assert.is((await post(server, 1)).statusCode, 200);
			assert.is((await post(server, 1)).statusCode, 429);
			assert.is((await server.inject("/api/transactions/unconfirmed")).statusCode, 200);
		} finally {
			await serviceProvider.dispose();
		}
	});

	it("GET /api/transactions/unconfirmed - returns json-safe transactions in a pagination envelope", async ({
		server,
		transactions,
	}) => {
		const response = await server.inject({ method: "GET", url: "/api/transactions/unconfirmed" });

		assert.is(response.statusCode, 200);

		const body = JSON.parse(response.payload);
		assert.is(body.meta.totalCount, 2);
		assert.is(body.meta.count, 2);
		assert.length(body.data, 2);

		assert.equal(body.data[0].hash, transactions[0].hash);
		assert.equal(body.data[0].value, "100000");
		assert.equal(body.data[0].nonce, "1");
		assert.false("serialized" in body.data[0]);
	});

	it("GET /api/transactions/unconfirmed - returns an empty page when the pool is empty", async ({
		server,
		transactions,
	}) => {
		transactions.splice(0);

		const response = await server.inject({ method: "GET", url: "/api/transactions/unconfirmed" });

		assert.is(response.statusCode, 200);

		const body = JSON.parse(response.payload);
		assert.is(body.meta.totalCount, 0);
		assert.equal(body.data, []);
	});

	it("GET /api/transactions/unconfirmed - paginates with limit and page", async ({ server, transactions }) => {
		const response = await server.inject({
			method: "GET",
			url: "/api/transactions/unconfirmed?limit=1&page=2",
		});

		assert.is(response.statusCode, 200);

		const body = JSON.parse(response.payload);
		assert.is(body.meta.totalCount, 2);
		assert.is(body.meta.pageCount, 2);
		assert.length(body.data, 1);
		assert.equal(body.data[0].hash, transactions[1].hash);
	});

	it("GET /api/transactions/unconfirmed - paginates with limit and offset", async ({ server, transactions }) => {
		const response = await server.inject({
			method: "GET",
			url: "/api/transactions/unconfirmed?limit=1&offset=1",
		});

		assert.is(response.statusCode, 200);

		const body = JSON.parse(response.payload);
		assert.is(body.meta.totalCount, 2);
		assert.length(body.data, 1);
		assert.equal(body.data[0].hash, transactions[1].hash);
		assert.is(body.meta.self, "/transactions/unconfirmed?limit=1&offset=1");
		assert.is(body.meta.previous, "/transactions/unconfirmed?limit=1&offset=0");
		assert.null(body.meta.next);
	});

	it("GET /api/transactions/unconfirmed - rejects a negative offset", async ({ server }) => {
		const response = await server.inject({
			method: "GET",
			url: "/api/transactions/unconfirmed?offset=-1",
		});

		assert.is(response.statusCode, 422);
	});

	it("GET /api/transactions/unconfirmed - rejects a limit above the configured maximum", async ({ server }) => {
		const response = await server.inject({
			method: "GET",
			url: "/api/transactions/unconfirmed?limit=101",
		});

		assert.is(response.statusCode, 422);
	});

	it("GET /api/transactions/unconfirmed - filters by from, to and address", async ({ server, transactions }) => {
		const [first, second] = transactions;

		let body = JSON.parse(
			(await server.inject({ method: "GET", url: `/api/transactions/unconfirmed?from=${first.from}` })).payload,
		);
		assert.length(body.data, 1);
		assert.equal(body.data[0].hash, first.hash);

		body = JSON.parse(
			(await server.inject({ method: "GET", url: `/api/transactions/unconfirmed?to=${second.to}` })).payload,
		);
		assert.length(body.data, 1);
		assert.equal(body.data[0].hash, second.hash);

		body = JSON.parse(
			(await server.inject({ method: "GET", url: `/api/transactions/unconfirmed?address=${first.from}` }))
				.payload,
		);
		assert.length(body.data, 1);
		assert.equal(body.data[0].hash, first.hash);

		body = JSON.parse(
			(await server.inject({ method: "GET", url: `/api/transactions/unconfirmed?address=${second.to}` })).payload,
		);
		assert.length(body.data, 1);
		assert.equal(body.data[0].hash, second.hash);
	});

	it("GET /api/transactions/unconfirmed - matches checksummed addresses case-insensitively", async ({
		server,
		transactions,
	}) => {
		const checksummed = "0xAbCdEf1234567890aBcDeF1234567890AbCdEf12";
		transactions.splice(0, transactions.length, { ...makeTransaction(1), from: checksummed } as any);

		const response = await server.inject({
			method: "GET",
			url: `/api/transactions/unconfirmed?from=${checksummed.toLowerCase()}`,
		});

		assert.is(response.statusCode, 200);
		assert.length(JSON.parse(response.payload).data, 1);
	});

	it("GET /api/transactions/unconfirmed - keeps the default limit within a lower configured maximum", async ({
		processor,
	}) => {
		// More transactions than the configured maximum, so the response size proves which
		// default was applied (50 from the schema default vs the controller's 100 fallback).
		const transactions = Array.from({ length: 60 }, (_, index) => makeTransaction(index + 1));

		const limited = makeConfiguration();
		limited.plugins.pagination.limit = 50;

		const { server, serviceProvider } = await bootstrapServer({ processor, transactions }, limited);

		try {
			const bare = await server.inject({ method: "GET", url: "/api/transactions/unconfirmed" });
			assert.is(bare.statusCode, 200);

			const body = JSON.parse(bare.payload);
			assert.is(body.meta.totalCount, 60);
			assert.length(body.data, 50);

			const aboveMaximum = await server.inject({
				method: "GET",
				url: "/api/transactions/unconfirmed?limit=60",
			});
			assert.is(aboveMaximum.statusCode, 422);
		} finally {
			await serviceProvider.dispose();
		}
	});

	it("GET /api/transactions/unconfirmed - links the next offset when the byte budget ends the page", async ({
		processor,
	}) => {
		const transactions = [1, 2, 3].map((n) => {
			const transaction = makeTransaction(n);
			const data = { ...transaction.toData(), data: "ab".repeat(1000) };

			return { ...transaction, toData: () => data };
		});

		const limited = makeConfiguration();
		limited.plugins.pagination.maxBytes = 6000;

		const { server, serviceProvider } = await bootstrapServer({ processor, transactions }, limited);

		try {
			let response = await server.inject({ method: "GET", url: "/api/transactions/unconfirmed?limit=3" });
			assert.is(response.statusCode, 200);

			let body = JSON.parse(response.payload);
			assert.equal(
				body.data.map(({ hash }) => hash),
				[transactions[0].hash, transactions[1].hash],
			);
			assert.is(body.meta.count, 2);
			assert.is(body.meta.totalCount, 3);
			assert.is(body.meta.next, "/transactions/unconfirmed?limit=3&offset=2");

			response = await server.inject({ method: "GET", url: `/api${body.meta.next}` });
			assert.is(response.statusCode, 200);

			body = JSON.parse(response.payload);
			assert.equal(
				body.data.map(({ hash }) => hash),
				[transactions[2].hash],
			);
			assert.null(body.meta.next);
		} finally {
			await serviceProvider.dispose();
		}
	});

	it("GET /api/transactions/unconfirmed - accepts comma separated address lists", async ({
		server,
		transactions,
	}) => {
		const [first, second] = transactions;

		const response = await server.inject({
			method: "GET",
			url: `/api/transactions/unconfirmed?from=${first.from},${second.from}`,
		});

		assert.is(response.statusCode, 200);
		assert.length(JSON.parse(response.payload).data, 2);
	});

	it("GET /api/transactions/unconfirmed - rejects reads past the concurrency limit but no other routes", async ({
		processor,
		transactions,
	}) => {
		const limited = makeConfiguration();
		limited.plugins.concurrencyLimit = { limit: 1, limitPerIp: 0 };

		const { server, serviceProvider } = await bootstrapServer({ processor, transactions }, limited);

		try {
			const { release, waitForHeld } = await holdFirstRead(server);

			const held = server.inject("/api/transactions/unconfirmed");
			await waitForHeld();

			assert.is((await server.inject("/api/transactions/unconfirmed")).statusCode, 503);
			assert.is((await server.inject(`/api/transactions/unconfirmed/${transactions[0].hash}`)).statusCode, 503);
			assert.is(
				(await server.inject({ method: "POST", payload: { transactions: ["aa"] }, url: "/api/transactions" }))
					.statusCode,
				200,
			);
			assert.is((await server.inject("/api/configuration")).statusCode, 200);
			assert.is((await server.inject("/")).statusCode, 200);

			release();
			assert.is((await held).statusCode, 200);
			assert.is((await server.inject("/api/transactions/unconfirmed")).statusCode, 200);
		} finally {
			await serviceProvider.dispose();
		}
	});

	it("GET /api/transactions/unconfirmed - limits concurrent reads per forwarded ip behind a trusted proxy", async ({
		processor,
		transactions,
	}) => {
		const limited = makeConfiguration();
		limited.plugins.concurrencyLimit = { limit: 10, limitPerIp: 1 };
		limited.plugins.trustProxy = true;

		const { server, serviceProvider } = await bootstrapServer({ processor, transactions }, limited);
		const from = (ip: string) => ({ headers: { "x-forwarded-for": ip }, url: "/api/transactions/unconfirmed" });

		try {
			const { release, waitForHeld } = await holdFirstRead(server);

			const held = server.inject(from("1.1.1.1"));
			await waitForHeld();

			assert.is((await server.inject(from("1.1.1.1"))).statusCode, 429);
			assert.is((await server.inject(from("2.2.2.2"))).statusCode, 200);

			release();
			assert.is((await held).statusCode, 200);
		} finally {
			await serviceProvider.dispose();
		}
	});

	it("GET /api/transactions/unconfirmed - limits concurrent reads per ip when the total limit is off", async ({
		processor,
		transactions,
	}) => {
		const limited = makeConfiguration();
		limited.plugins.concurrencyLimit = { limit: 0, limitPerIp: 1 };

		const { server, serviceProvider } = await bootstrapServer({ processor, transactions }, limited);

		try {
			const { release, waitForHeld } = await holdFirstRead(server);

			const held = server.inject("/api/transactions/unconfirmed");
			await waitForHeld();

			assert.is((await server.inject("/api/transactions/unconfirmed")).statusCode, 429);

			release();
			assert.is((await held).statusCode, 200);
		} finally {
			await serviceProvider.dispose();
		}
	});

	for (const [label, enabled] of [
		["enabled", true],
		["disabled", false],
	] as const) {
		it(`GET /api/transactions/unconfirmed - does not limit concurrent reads per ip for ips the rate limit whitelists while rate limiting is ${label}`, async ({
			processor,
			transactions,
		}) => {
			const limited = makeConfiguration();
			limited.plugins.concurrencyLimit = { limit: 10, limitPerIp: 1 };
			limited.plugins.rateLimit = { ...limited.plugins.rateLimit, enabled, whitelist: ["1.1.1.*"] };
			limited.plugins.trustProxy = true;

			const { server, serviceProvider } = await bootstrapServer({ processor, transactions }, limited);
			const from = (ip: string) => ({
				headers: { "x-forwarded-for": ip },
				url: "/api/transactions/unconfirmed",
			});

			try {
				const { release, waitForHeld } = await holdFirstRead(server);

				const held = server.inject(from("1.1.1.1"));
				await waitForHeld();

				assert.is((await server.inject(from("1.1.1.1"))).statusCode, 200);

				release();
				assert.is((await held).statusCode, 200);
			} finally {
				await serviceProvider.dispose();
			}
		});
	}

	it("GET /api/transactions/unconfirmed/{hash} - returns a single json-safe transaction", async ({
		server,
		transactions,
	}) => {
		const response = await server.inject({
			method: "GET",
			url: `/api/transactions/unconfirmed/${transactions[0].hash}`,
		});

		assert.is(response.statusCode, 200);

		const body = JSON.parse(response.payload);
		assert.equal(body.data.hash, transactions[0].hash);
		assert.equal(body.data.value, "100000");
		assert.false("serialized" in body.data);
	});

	it("GET /api/transactions/unconfirmed/{hash} - returns 404 for an unknown hash", async ({ server }) => {
		const response = await server.inject({
			method: "GET",
			url: `/api/transactions/unconfirmed/${"f".repeat(64)}`,
		});

		assert.is(response.statusCode, 404);
	});

	it("GET /api/transactions/unconfirmed/{hash} - rejects a malformed hash", async ({ server }) => {
		const response = await server.inject({ method: "GET", url: "/api/transactions/unconfirmed/nope" });

		assert.is(response.statusCode, 422);
	});

	it("GET /api/transactions/unconfirmed/{hash} - matches the hash case-insensitively", async ({
		server,
		transactions,
	}) => {
		// 0xab yields a hash containing letters, so the uppercase lookup actually differs.
		transactions.splice(0, transactions.length, makeTransaction(0xab));

		const response = await server.inject({
			method: "GET",
			url: `/api/transactions/unconfirmed/${"ab".repeat(32).toUpperCase()}`,
		});

		assert.is(response.statusCode, 200);
		assert.equal(JSON.parse(response.payload).data.hash, "ab".repeat(32));
	});
});
