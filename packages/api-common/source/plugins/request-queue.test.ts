import { Server } from "@hapi/hapi";
import { describe } from "@mainsail/test-runner";
import http from "node:http";
import net from "node:net";

import { costRateLimit } from "./cost-rate-limit";
import { requestQueue } from "./request-queue";

const queued = { plugins: { requestQueue: { enabled: true } } };

const makeServer = async (options: { concurrent: number; queued: number }) => {
	const server = new Server({ host: "127.0.0.1", port: 0 });
	const pending: Array<() => void> = [];
	const started: string[] = [];
	const seen = { arrived: 0, closed: 0, finished: 0, validated: 0 };
	const hold = (request: { query: { name?: string } }) => {
		started.push(request.query.name ?? "");

		return new Promise((resolve) => pending.push(() => resolve("ok")));
	};

	server.route({ handler: hold, method: "GET", options: queued, path: "/slow" });
	server.route({ handler: () => "ok", method: "GET", options: queued, path: "/" });
	server.route({
		handler: () => {
			throw new Error("failed");
		},
		method: "GET",
		options: queued,
		path: "/error",
	});
	server.route({
		handler: () => "ok",
		method: "POST",
		options: {
			...queued,
			validate: {
				payload: () => {
					throw new Error("invalid");
				},
			},
		},
		path: "/validated",
	});
	server.route({ handler: () => "ok", method: "POST", options: queued, path: "/upload" });
	server.route({
		handler: hold,
		method: "POST",
		options: {
			...queued,
			validate: {
				payload: async (value: unknown) => {
					seen.validated++;

					return value;
				},
			},
		},
		path: "/held",
	});
	server.route({
		handler: hold,
		method: "GET",
		options: { ...queued, timeout: { server: 50 } },
		path: "/hasty",
	});
	server.route({ handler: hold, method: "GET", path: "/open" });

	server.ext("onRequest", (request, h) => {
		seen.arrived++;

		return h.continue;
	});

	await server.register({ options, plugin: requestQueue });

	server.events.on("response", () => seen.finished++);
	server.listener.on("connection", (socket) => socket.once("close", () => seen.closed++));

	const waitFor = async (condition: () => boolean) => {
		const startedAt = Date.now();

		while (!condition()) {
			if (Date.now() - startedAt > 1000) {
				throw new Error("Condition was not met in time");
			}

			await new Promise((resolve) => setImmediate(resolve));
		}
	};

	const releaseOne = () => pending.shift()?.();

	const releaseAll = () => {
		for (const resolve of pending.splice(0)) {
			resolve();
		}
	};

	return { pending, releaseAll, releaseOne, seen, server, started, waitFor };
};

const startUpload = (server: Server, path = "/upload", size = "Content-Length: 100"): net.Socket => {
	const socket = net.connect(Number(server.info.port), "127.0.0.1");
	socket.on("error", () => {});
	socket.write(`POST ${path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n${size}\r\n\r\n`);

	return socket;
};

const within = <T>(promise: Promise<T>, ms = 500): Promise<T | undefined> =>
	Promise.race([promise, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms))]);

describe("requestQueue", ({ it, beforeAll, afterAll, assert, nock, spy }) => {
	beforeAll(() => nock.restore());
	afterAll(() => nock.activate());

	it("should expose name, version and once", () => {
		assert.is(requestQueue.name, "request-queue");
		assert.is(requestQueue.version, "1.0.0");
		assert.true(requestQueue.once);
	});

	it("should register nothing when no request may run", async () => {
		const server = new Server();
		const ext = spy(server, "ext");

		await requestQueue.register(server, { concurrent: 0, queued: 8 });

		ext.neverCalled();
	});

	it("should run the allowed number of requests and start the waiting ones in arrival order", async () => {
		const { releaseAll, releaseOne, server, started, waitFor } = await makeServer({ concurrent: 2, queued: 2 });

		const responses = ["a", "b", "c", "d"].map((name) => server.inject(`/slow?name=${name}`));
		await waitFor(() => started.length === 2);
		await new Promise((resolve) => setTimeout(resolve, 10));

		assert.equal(started, ["a", "b"]);

		releaseOne();
		await waitFor(() => started.length === 3);

		assert.equal(started, ["a", "b", "c"]);

		releaseOne();
		await waitFor(() => started.length === 4);
		releaseAll();

		assert.equal(started, ["a", "b", "c", "d"]);
		for (const response of await Promise.all(responses)) {
			assert.is(response.statusCode, 200);
		}
	});

	it("should refuse requests with a 429 before validating them once the queue is full", async () => {
		const { releaseAll, server, started, waitFor } = await makeServer({ concurrent: 1, queued: 1 });

		const running = server.inject("/slow?name=a");
		await waitFor(() => started.length === 1);
		const waiting = server.inject("/slow?name=b");
		await new Promise((resolve) => setTimeout(resolve, 10));

		const refused = await server.inject({ method: "POST", payload: {}, url: "/validated" });

		assert.is(refused.statusCode, 429);
		assert.undefined((refused.request.response as { isBoom?: boolean }).isBoom);
		assert.equal(JSON.parse(refused.payload), {
			error: "Too Many Requests",
			message: "Too many concurrent requests",
			statusCode: 429,
		});

		releaseAll();
		assert.is((await running).statusCode, 200);
		await waitFor(() => started.length === 2);
		releaseAll();
		assert.is((await waiting).statusCode, 200);
	});

	it("should leave routes that do not opt in alone", async () => {
		const { releaseAll, server, started, waitFor } = await makeServer({ concurrent: 1, queued: 0 });

		const held = server.inject("/slow?name=a");
		await waitFor(() => started.length === 1);
		const open = server.inject("/open?name=open");
		await waitFor(() => started.length === 2);

		assert.is((await server.inject("/")).statusCode, 429);

		releaseAll();
		assert.is((await held).statusCode, 200);
		assert.is((await open).statusCode, 200);
	});

	it("should free the slot of a request that fails validation or whose handler fails", async () => {
		const { server } = await makeServer({ concurrent: 1, queued: 0 });

		assert.is((await server.inject({ method: "POST", payload: {}, url: "/validated" })).statusCode, 400);
		assert.is((await server.inject("/error")).statusCode, 500);
		assert.is((await server.inject("/")).statusCode, 200);
	});

	it("should give the place of a client that left the queue to the next request", async () => {
		const { releaseAll, releaseOne, server, started, waitFor } = await makeServer({ concurrent: 1, queued: 1 });
		await server.start();

		const running = server.inject("/slow?name=a");
		await waitFor(() => started.length === 1);

		const leaving = http.get(`${server.info.uri}/slow?name=left`);
		leaving.on("error", () => {});
		await new Promise((resolve) => setTimeout(resolve, 50));

		assert.is((await server.inject("/")).statusCode, 429);

		leaving.destroy();
		await new Promise((resolve) => setTimeout(resolve, 50));

		const next = server.inject("/slow?name=b");
		await new Promise((resolve) => setTimeout(resolve, 10));
		releaseOne();
		await waitFor(() => started.length === 2);
		releaseAll();

		assert.equal(started, ["a", "b"]);
		assert.is((await running).statusCode, 200);
		assert.is((await next).statusCode, 200);
		assert.is((await server.inject("/")).statusCode, 200);

		await server.stop();
	});

	it("should answer a request that fails validation without a slot or a place in the queue", async () => {
		const { releaseAll, server, started, waitFor } = await makeServer({ concurrent: 1, queued: 1 });

		const running = server.inject("/slow?name=a");
		await waitFor(() => started.length === 1);

		const invalid = await within(server.inject({ method: "POST", payload: {}, url: "/validated" }));

		assert.is(invalid?.statusCode, 400);

		releaseAll();
		assert.is((await running).statusCode, 200);
	});

	it("should not hold a slot for a request whose payload is still arriving", async () => {
		const { seen, server, waitFor } = await makeServer({ concurrent: 1, queued: 0 });
		await server.start();

		const uploading = startUpload(server);
		await waitFor(() => seen.arrived === 1);

		try {
			assert.is((await server.inject("/")).statusCode, 200);
			assert.false(uploading.destroyed);
		} finally {
			uploading.destroy();
			await server.stop();
		}
	});

	it("should refuse a request before its payload arrives while the queue is full", async () => {
		const { releaseAll, server, started, waitFor } = await makeServer({ concurrent: 1, queued: 0 });
		await server.start();

		const running = server.inject("/slow?name=a");
		await waitFor(() => started.length === 1);

		const socket = startUpload(server);
		const answer = new Promise<string>((resolve) => socket.once("data", (data) => resolve(data.toString())));

		try {
			assert.match((await within(answer)) ?? "", /^HTTP\/1\.1 429/);
		} finally {
			releaseAll();
			socket.destroy();
			await running;
			await server.stop();
		}
	});

	it("should free the slot of a request whose client left while it ran", async () => {
		const { releaseAll, seen, server, started, waitFor } = await makeServer({ concurrent: 1, queued: 0 });
		await server.start();

		const socket = net.connect(Number(server.info.port), "127.0.0.1");
		socket.on("error", () => {});
		socket.write(
			"POST /held?name=a HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}",
		);

		try {
			await waitFor(() => started.length === 1);
			socket.destroy();
			await waitFor(() => seen.closed === 1);
			releaseAll();
			await waitFor(() => seen.finished === 1);

			assert.is((await server.inject("/")).statusCode, 200);
		} finally {
			releaseAll();
			socket.destroy();
			await server.stop();
		}
	});

	it("should give the place of a client that left after its payload arrived to the next request", async () => {
		const { releaseAll, releaseOne, seen, server, started, waitFor } = await makeServer({
			concurrent: 1,
			queued: 1,
		});
		await server.start();

		const running = server.inject("/slow?name=a");
		await waitFor(() => started.length === 1);

		const leaving = net.connect(Number(server.info.port), "127.0.0.1");
		leaving.on("error", () => {});
		leaving.write(
			"POST /held?name=left HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}",
		);

		try {
			await waitFor(() => seen.validated === 1);
			leaving.destroy();
			await waitFor(() => seen.finished === 1);

			const next = server.inject("/slow?name=b");
			await new Promise((resolve) => setTimeout(resolve, 10));
			releaseOne();
			await waitFor(() => started.length === 2);
			releaseAll();

			assert.equal(started, ["a", "b"]);
			assert.is((await running).statusCode, 200);
			assert.is((await next).statusCode, 200);
		} finally {
			releaseAll();
			leaving.destroy();
			await server.stop();
		}
	});

	it("should free the slot of a request that came from the queue and whose client left while it ran", async () => {
		const { releaseAll, releaseOne, seen, server, started, waitFor } = await makeServer({
			concurrent: 1,
			queued: 1,
		});
		await server.start();

		const running = server.inject("/slow?name=a");
		await waitFor(() => started.length === 1);

		const leaving = net.connect(Number(server.info.port), "127.0.0.1");
		leaving.on("error", () => {});
		leaving.write(
			"POST /held?name=left HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}",
		);

		try {
			await waitFor(() => seen.validated === 1);
			await new Promise((resolve) => setTimeout(resolve, 10));
			releaseOne();
			await waitFor(() => started.length === 2);
			leaving.destroy();
			await waitFor(() => seen.closed === 1);
			releaseAll();
			await waitFor(() => seen.finished === 2);

			assert.is((await running).statusCode, 200);
			assert.is((await within(server.inject("/")))?.statusCode, 200);
		} finally {
			releaseAll();
			leaving.destroy();
			await server.stop();
		}
	});

	it("should give the place of a waiting request that ran out of time to the next request", async () => {
		const { releaseOne, server, started, waitFor } = await makeServer({ concurrent: 1, queued: 1 });

		const running = server.inject("/slow?name=a");
		await waitFor(() => started.length === 1);

		assert.is((await within(server.inject("/hasty?name=b")))?.statusCode, 503);

		const waiting = server.inject("/slow?name=c");

		assert.undefined(await within(waiting, 50));

		releaseOne();
		await waitFor(() => started.length === 2);
		releaseOne();

		assert.equal(started, ["a", "c"]);
		assert.equal(
			(await Promise.all([running, waiting])).map((response) => response.statusCode),
			[200, 200],
		);
	});

	it("should not charge the cost rate limit for a request the queue refuses", async () => {
		const server = new Server();
		const pending: Array<() => void> = [];
		let arrive!: () => void;
		const arrived = new Promise<void>((resolve) => (arrive = resolve));

		server.route({
			handler: () => new Promise((resolve) => pending.push(() => resolve("ok"))),
			method: "GET",
			options: { plugins: { costRateLimit: { points: () => 1 }, requestQueue: { enabled: true } } },
			path: "/",
		});
		server.ext("onPostAuth", async (request, h) => {
			if (request.query.late) {
				await arrived;
			}

			return h.continue;
		});
		await server.register({
			options: {
				duration: 60,
				enabled: true,
				headerPrefix: "X-RateLimit",
				message: "Too many points",
				points: 2,
				trustProxy: false,
				whitelist: [],
			},
			plugin: costRateLimit,
		});
		await server.register({ options: { concurrent: 1, queued: 0 }, plugin: requestQueue });

		const late = server.inject("/?late=1");
		await new Promise((resolve) => setTimeout(resolve, 10));
		const first = server.inject("/");
		await new Promise((resolve) => setTimeout(resolve, 10));
		arrive();
		const refused = await late;

		assert.is(refused.statusCode, 429);
		assert.equal(JSON.parse(refused.payload).message, "Too many concurrent requests");

		pending.shift()?.();
		assert.is((await first).statusCode, 200);

		const second = server.inject("/");
		await new Promise((resolve) => setTimeout(resolve, 10));
		pending.shift()?.();

		assert.is((await second).statusCode, 200);
		assert.is((await second).headers["x-ratelimit-remaining"], "0");
	});

	it("should let payloads wait for a slot only while they fit into the slots together", async () => {
		const { releaseAll, releaseOne, server, started, waitFor } = await makeServer({ concurrent: 1, queued: 4 });
		const held = (name: string, length: number) =>
			server.inject({ method: "POST", payload: { a: "x".repeat(length - 8) }, url: `/held?name=${name}` });

		const running = server.inject("/slow?name=a");
		await waitFor(() => started.length === 1);

		const waiting = [held("b", 600_000), held("c", 448_576)];

		assert.is((await within(held("d", 9)))?.statusCode, 429);

		releaseOne();
		await waitFor(() => started.length === 2);
		waiting.push(held("e", 600_000));

		assert.is((await within(held("f", 9)))?.statusCode, 429);

		releaseOne();
		await waitFor(() => started.length === 3);
		releaseOne();
		await waitFor(() => started.length === 4);
		releaseAll();

		assert.equal(started, ["a", "b", "c", "e"]);
		assert.equal(
			(await Promise.all([running, ...waiting])).map((response) => response.statusCode),
			[200, 200, 200, 200],
		);
	});

	it("should let a request without a payload wait while payloads fill the slots", async () => {
		const { releaseAll, seen, server, started, waitFor } = await makeServer({ concurrent: 1, queued: 4 });

		const running = server.inject("/slow?name=a");
		await waitFor(() => started.length === 1);

		const waiting = [server.inject({ method: "POST", payload: { a: "x".repeat(1_048_568) }, url: "/held?name=b" })];
		await waitFor(() => seen.validated === 1);
		waiting.push(server.inject("/slow?name=c"));

		assert.undefined(await within(waiting[1], 50));

		releaseAll();
		await waitFor(() => started.length === 2);
		releaseAll();
		await waitFor(() => started.length === 3);
		releaseAll();

		assert.equal(
			(await Promise.all([running, ...waiting])).map((response) => response.statusCode),
			[200, 200, 200],
		);
	});

	it("should refuse a payload that no longer fits once it has arrived", async () => {
		const { releaseAll, seen, server, started, waitFor } = await makeServer({ concurrent: 1, queued: 4 });
		await server.start();

		const late = startUpload(server, "/held?name=late", "Content-Length: 600000");
		const answer = new Promise<string>((resolve) => late.once("data", (data) => resolve(data.toString())));
		await waitFor(() => seen.arrived === 1);

		const running = server.inject("/slow?name=a");
		await waitFor(() => started.length === 1);
		const waiting = server.inject({ method: "POST", payload: { a: "x".repeat(599_992) }, url: "/held?name=b" });
		await waitFor(() => seen.validated === 1);

		late.write(`{"a":"${"x".repeat(599_992)}"}`);

		try {
			assert.match((await within(answer)) ?? "", /^HTTP\/1\.1 429/);
		} finally {
			releaseAll();
			await waitFor(() => started.length === 2);
			releaseAll();
			late.destroy();
			await Promise.all([running, waiting]);
			await server.stop();
		}
	});

	it("should count a waiting payload of unknown size as a full payload", async () => {
		const { releaseAll, seen, server, started, waitFor } = await makeServer({ concurrent: 1, queued: 4 });
		await server.start();

		const running = server.inject("/slow?name=a");
		await waitFor(() => started.length === 1);
		const waiting = startUpload(server, "/held?name=b", "Transfer-Encoding: chunked");
		waiting.write('7\r\n{"a":1}\r\n0\r\n\r\n');
		await waitFor(() => seen.validated === 1);
		const next = await within(server.inject({ method: "POST", payload: {}, url: "/held?name=c" }));

		try {
			assert.is(next?.statusCode, 429);
		} finally {
			releaseAll();
			await waitFor(() => started.length === 2);
			releaseAll();
			waiting.destroy();
			await running;
			await server.stop();
		}
	});

	it("should refuse a payload that cannot wait before it arrives", async () => {
		const { releaseAll, seen, server, started, waitFor } = await makeServer({ concurrent: 1, queued: 4 });
		await server.start();

		const running = server.inject("/slow?name=a");
		await waitFor(() => started.length === 1);
		const waiting = server.inject({ method: "POST", payload: { a: "x".repeat(1_048_568) }, url: "/held?name=b" });
		await waitFor(() => seen.validated === 1);

		const late = startUpload(server, "/held?name=late", "Content-Length: 9");
		const answer = new Promise<string>((resolve) => late.once("data", (data) => resolve(data.toString())));

		try {
			assert.match((await within(answer)) ?? "", /^HTTP\/1\.1 429/);
		} finally {
			releaseAll();
			await waitFor(() => started.length === 2);
			releaseAll();
			late.destroy();
			await Promise.all([running, waiting]);
			await server.stop();
		}
	});

	it("should let one full payload wait for each request that may run", async () => {
		const { releaseAll, seen, server, started, waitFor } = await makeServer({ concurrent: 2, queued: 4 });
		const held = (name: string) =>
			server.inject({ method: "POST", payload: { a: "x".repeat(1_048_568) }, url: `/held?name=${name}` });

		const running = [server.inject("/slow?name=a"), server.inject("/slow?name=b")];
		await waitFor(() => started.length === 2);

		const waiting = [held("c"), held("d")];
		await waitFor(() => seen.validated === 2);

		assert.is((await within(held("e")))?.statusCode, 429);

		releaseAll();
		await waitFor(() => started.length === 4);
		releaseAll();

		assert.equal(
			(await Promise.all([...running, ...waiting])).map((response) => response.statusCode),
			[200, 200, 200, 200],
		);
	});
});
