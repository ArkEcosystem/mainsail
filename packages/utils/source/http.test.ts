import Boom from "@hapi/boom";
import Hapi from "@hapi/hapi";

import { describe } from "@mainsail/test-runner";
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { http } from "./http";
import { sleep } from "./sleep";

describe("HTTP", ({ it, assert, beforeAll, afterAll, each, clock }) => {
	let server: Hapi.Server;
	let serverURL: string;

	// Servers that are not HTTP servers, so that they can answer a request badly: each hands the socket
	// of a request to `answer`. Resolves with the URL and with a promise of the first request's arrival.
	const badServers: Server[] = [];
	const serveBadly = async (answer: (socket: Socket) => void): Promise<{ url: string; asked: Promise<void> }> => {
		let onAsked!: () => void;
		const asked = new Promise<void>((resolve) => (onAsked = resolve));
		const badServer = createServer((socket) => {
			socket.on("error", () => {});
			socket.once("data", () => {
				answer(socket);
				onAsked();
			});
		});
		badServers.push(badServer);
		await new Promise<void>((resolve) => badServer.listen(0, "127.0.0.1", resolve));

		return { asked, url: `http://127.0.0.1:${(badServer.address() as AddressInfo).port}/` };
	};

	beforeAll(async () => {
		process.env.NOCK_OFF = true;

		server = Hapi.server({
			host: "localhost",
			port: 3000,
		});

		server.route({
			handler: (_, h) => h.response("success").type("application/json"),
			method: "GET",
			path: "/malformed",
		});

		server.route({
			handler: async () => {
				await sleep(2000);

				return {};
			},
			method: "GET",
			path: "/timeout",
		});

		server.route({
			handler: () => ({}),
			method: "GET",
			path: "/get",
		});

		server.route({
			handler: () => Boom.notFound(),
			method: "GET",
			path: "/status/404",
		});

		server.route({
			handler: () => ({}),
			method: "POST",
			path: "/post",
		});

		server.route({
			handler: (_, h) => h.response({}).code(201),
			method: "POST",
			path: "/status/201",
		});

		server.route({
			handler: () => ({}),
			method: "PUT",
			path: "/put",
		});

		server.route({
			handler: () => ({}),
			method: "PATCH",
			path: "/patch",
		});

		server.route({
			handler: () => ({}),
			method: "DELETE",
			path: "/delete",
		});

		server.route({
			handler: (_, h) => {
				const payload = "a".repeat(h.request.query["size"]);
				return h.response(payload).code(200);
			},
			method: "GET",
			path: "/payload",
		});

		await server.start();

		serverURL = server.info.uri;
	});

	afterAll(async () => {
		delete process.env.NOCK_OFF;
		server.stop();
		for (const badServer of badServers) {
			badServer.close();
		}
	});

	it("#get - should send a request and receive status code 200", async () => {
		const { statusCode } = await http.get(`${serverURL}/get?key=value`);

		assert.equal(statusCode, 200);
	});

	it("#get - should report the address the connection was made to", async () => {
		const { remoteAddress } = await http.get(`${serverURL}/get`, { agent: false });

		assert.true(["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remoteAddress!), remoteAddress);
	});

	it("#get - should use the given agent and lookup instead of the global agent", async () => {
		const lookups: string[] = [];
		const lookup = (hostname: string, _: unknown, callback: (error: Error) => void) => {
			lookups.push(hostname);
			callback(new Error("lookup refused"));
		};

		await assert.rejects(
			() => http.get(`${serverURL}/get`, { agent: false, lookup: lookup as any }),
			"lookup refused",
		);
		assert.equal(lookups, ["localhost"]);
	});

	it("#get - should connect to an IPv6 literal", async () => {
		// URL.hostname keeps the brackets of an IPv6 literal; passing them on would resolve "[::1]" as a name.
		const ipv6Server = Hapi.server({ host: "::1", port: 0 });
		ipv6Server.route({ handler: () => ({}), method: "GET", path: "/get" });
		await ipv6Server.start();

		try {
			const { statusCode } = await http.get(`http://[::1]:${ipv6Server.info.port}/get`);

			assert.equal(statusCode, 200);
		} finally {
			await ipv6Server.stop();
		}
	});

	it("#get - should send a request and receive status code 404", async () => {
		await assert.rejects(() => http.get(`${serverURL}/status/404`), "Not Found");
	});

	it("#get - should send a request and throw when malformed JSON is received", async () => {
		await assert.rejects(
			() => http.get(`${serverURL}/malformed`),
			"Unexpected token 's', \"success\" is not valid JSON",
		);
	});

	it("#get - should send a request and throw when the request times out", async () => {
		await assert.rejects(() => http.get(`${serverURL}/timeout`, { timeout: 1000 }), "Request timed out");
	});

	each(
		"#get - should throw when the connection closes before the response is complete:",
		async ({ dataset: [, answer] }) => {
			const { url } = await serveBadly((socket) => socket.end(answer));

			await assert.rejects(() => http.get(url), "Connection closed before the response was complete");
		},
		[
			["a body cut short", "HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nhalf"],
			[
				"a chunked body without its last chunk",
				"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nhalf\r\n",
			],
			[
				"an answer that is no response",
				"HTTP/1.1 101 Switching Protocols\r\nUpgrade: other\r\nConnection: Upgrade\r\n\r\n",
			],
		] as [string, string][],
	);

	it("#get - should throw when the response takes too long in all, however alive the server looks", async () => {
		// Sends a byte of the body again and again, so the request never goes without a sign of life.
		const { asked, url } = await serveBadly((socket) => {
			socket.write("HTTP/1.1 200 OK\r\nContent-Length: 100000\r\n\r\n");
			const drip = setInterval(() => (socket.destroyed ? clearInterval(drip) : socket.write("x")), 20);
		});
		const fakeTimers = clock({ toFake: ["setTimeout", "clearTimeout"] });

		const response = http.get(url, { timeout: 200 }).catch((error) => error);
		await asked;
		fakeTimers.tick(30_000);

		assert.equal((await response).message, "Request took too long");
	});

	it("#head - should send a request and receive status code 200", async () => {
		const { statusCode } = await http.head(`${serverURL}/get?key=value`);

		assert.equal(statusCode, 200);
	});

	it("#head - should send a request and receive status code 404", async () => {
		await assert.rejects(() => http.head(`${serverURL}/status/404`), "Not Found");
	});

	// HTTP GET will throw error because body is malformed
	it("#head - should send a request and receive status code 200 because malformed JSON is not received in body", async () => {
		const { statusCode } = await http.head(`${serverURL}/malformed`);

		assert.equal(statusCode, 200);
	});

	it("#head - should send a request and throw when the request times out", async () => {
		await assert.rejects(() => http.head(`${serverURL}/timeout`, { timeout: 1000 }), "Request timed out");
	});

	it("#post - should send a request and receive status code 200", async () => {
		const { statusCode } = await http.post(`${serverURL}/post`);

		assert.equal(statusCode, 200);
	});

	it("#post - should send a request and receive status code 201", async () => {
		const { statusCode } = await http.post(`${serverURL}/status/201`);

		assert.equal(statusCode, 201);
	});

	it("#post - should send a request with a body and receive status code 200", async () => {
		const { statusCode } = await http.post(`${serverURL}/post`, { body: { key: "value" } });

		assert.equal(statusCode, 200);
	});

	it("#put - should send a request and receive status code 200", async () => {
		const { statusCode } = await http.put(`${serverURL}/put`);

		assert.equal(statusCode, 200);
	});

	it("#patch - should send a request and receive status code 200", async () => {
		const { statusCode } = await http.patch(`${serverURL}/patch`);

		assert.equal(statusCode, 200);
	});

	it("#delete - should send a request and receive status code 200", async () => {
		const { statusCode } = await http.delete(`${serverURL}/delete`);

		assert.equal(statusCode, 200);
	});

	each(
		"get - should respect maxContentLength",
		async ({
			dataset: { responseSize, maxContentLength, success },
		}: {
			dataset: { responseSize: number; maxContentLength?: number; success: boolean };
		}) => {
			try {
				const { statusCode, data } = await http.get(`${serverURL}/payload?size=${responseSize}`, {
					maxContentLength,
				});

				assert.true(success);
				assert.equal(statusCode, 200);
				assert.equal(data, "a".repeat(responseSize));
			} catch (error) {
				assert.false(success);
				assert.equal(error.message, "response too large");
			}
		},
		[
			{ responseSize: 0, success: true },
			{ responseSize: 100, success: true },
			{ maxContentLength: 0, responseSize: 0, success: true },
			{ maxContentLength: 0, responseSize: 10, success: false },
			{ maxContentLength: 100, responseSize: 100, success: true },
			{ maxContentLength: 100, responseSize: 101, success: false },
			{ maxContentLength: 999, responseSize: 500, success: true },
			{ maxContentLength: 999, responseSize: 500_000, success: false },
			{ maxContentLength: 500_000, responseSize: 400_000, success: true },
		],
	);
});
