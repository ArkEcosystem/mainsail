import { describe } from "@mainsail/test-runner";
import { Enums } from "@mainsail/constants";

import { constants } from "../source/constants.js";
import { decode } from "../source/message.js";
import {
	cleanup,
	Client,
	connectPeer,
	makeRoute,
	override,
	sleep,
	startNode,
	until,
} from "../test/helpers/transport.js";

const MEGABYTE = 1024 * 1024;

// Routes of every size: answers of a few bytes, of some hundred kilobytes, of a megabyte, and one that
// takes large requests.
const routes = () => [
	makeRoute("echo", async (_, data) => data),
	makeRoute("tiny", async () => Buffer.alloc(6, 1), { maxConcurrentRequests: 8, maxQueuedRequests: 8 }),
	makeRoute("mid", async () => Buffer.alloc(1 + Math.floor(Math.random() * 300 * 1024), 1), {
		maxConcurrentRequests: 2,
		maxQueuedRequests: 2,
	}),
	makeRoute("big", async () => Buffer.alloc(MEGABYTE, 1), { maxConcurrentRequests: 10, maxQueuedRequests: 4 }),
	makeRoute("sink", async () => Buffer.alloc(1), {
		maxConcurrentRequests: 2,
		maxPayload: { request: 2 * MEGABYTE, response: 1024 },
		maxQueuedRequests: 2,
	}),
];

describe("Transport: requests", ({ it, assert, beforeAll, afterAll, afterEach, nock }) => {
	// Real sockets on both ends: the stand-ins the interception of HTTP puts in do not behave like them.
	beforeAll(() => nock.restore());
	afterAll(() => nock.activate());
	afterEach(cleanup);

	it("should cut off a peer that asks without reading the answers, at the limit of the route", async () => {
		const node = await startNode({ routes: routes() });
		const client = await connectPeer(node);
		client.ws.pause();

		// A megabyte per answer: a peer that is not held to its limits would have us keep them all.
		let sent = 0;
		while (sent < 200 && node.repository.has(client.source)) {
			client.send({ id: ++sent, path: "big", payload: Buffer.alloc(0), type: "request" });
			await sleep(2);
		}

		// The route lets ten be in flight; the system's own socket buffers take the first few answers.
		assert.false(node.repository.has(client.source));
		assert.true(sent < 40, `closed after ${sent} requests`);
		assert.true(node.closeLine().includes("protocolError (More than 10 big requests in flight)"), node.closeLine());

		const healthy = await connectPeer(node);
		assert.equal((await healthy.request("echo", Buffer.from("hi"), 1)).statusCode, 200);
	});

	it("should never take a peer that keeps every route at its limit for one that exceeds it", async () => {
		const node = await startNode({ routes: routes() });
		const client = await connectPeer(node);
		const limits: Record<string, number> = { big: 10, mid: 2, sink: 2, tiny: 8 };
		const pathOf = new Map<number, string>();
		const statuses = new Set<number>();
		let answered = 0;
		let nextId = 0;
		let running = true;

		const ask = (path: string) => {
			const id = ++nextId;
			pathOf.set(id, path);
			// A stream of large frames towards the node keeps its reads of this socket full.
			const payload =
				path === "sink" ? Buffer.alloc(64 * 1024 + Math.floor(Math.random() * MEGABYTE), 2) : Buffer.alloc(0);
			client.send({ id, path, payload, type: "request" });
		};

		// The next request leaves inside the event that delivers the response: as early as a peer can ask.
		client.ws.on("message", (data: Buffer) => {
			const frame: any = decode(data);
			const path = pathOf.get(frame.id)!;
			pathOf.delete(frame.id);
			answered++;
			statuses.add(frame.statusCode);
			client.frames.length = 0;
			if (running) {
				ask(path);
			}
		});
		for (const [path, limit] of Object.entries(limits)) {
			for (let index = 0; index < limit; index++) {
				ask(path);
			}
		}

		// It reads in bursts, so the node's answers keep running into a full socket.
		const deadline = Date.now() + 1500;
		while (Date.now() < deadline && !client.closed) {
			client.ws.pause();
			await sleep(Math.random() * 15);
			client.ws.resume();
			await sleep(Math.random() * 15);
		}
		running = false;
		await sleep(200);

		assert.false(client.closed, node.closeLine());
		assert.equal([...statuses], [200]);
		assert.true(answered > 100, `${answered} answers`);
	});

	it("should carry the requests of two nodes both ways at once with every queue full", async () => {
		const alice = await startNode({ loopback: true, routes: routes() });
		const bob = await startNode({ loopback: true, routes: routes() });
		await bob.service.dial(alice.url);
		const fromBob = bob.repository.get("127.0.0.1")!;
		const fromAlice = alice.repository.get("127.0.0.1")!;
		const failures: string[] = [];
		let answered = 0;

		// As many callers per route as it lets through and queues: a request is always waiting its turn.
		const deadline = Date.now() + 1500;
		const callers = (connection: typeof fromBob, path: string, count: number, payload: () => Buffer) =>
			Array.from({ length: count }, async () => {
				while (Date.now() < deadline) {
					try {
						const response = await connection.request(path, payload());
						assert.equal(response.statusCode, 200);
						answered++;
					} catch (error) {
						failures.push(`${path}: ${error.reason ?? error.message}`);
						return;
					}
				}
			});
		const none = () => Buffer.alloc(0);
		const large = () => Buffer.alloc(64 * 1024 + Math.floor(Math.random() * MEGABYTE), 2);

		await Promise.all(
			[fromBob, fromAlice].flatMap((connection) => [
				...callers(connection, "tiny", 16, none),
				...callers(connection, "mid", 4, none),
				...callers(connection, "big", 14, none),
				...callers(connection, "sink", 4, large),
			]),
		);

		assert.equal(failures, []);
		assert.equal(
			[fromBob.state, fromAlice.state],
			[Enums.P2P.ConnectionState.Open, Enums.P2P.ConnectionState.Open],
		);
		assert.true(answered > 100, `${answered} answers`);
	});

	it("should carry a payload of the largest size a route may have, both ways, and nothing larger", async () => {
		const path = "p".repeat(constants.MAX_PATH_LENGTH);
		const limits = { maxPayload: { request: constants.MAX_PAYLOAD, response: constants.MAX_PAYLOAD } };
		// Answers with as many bytes as the first four bytes of the request say.
		const sized = () => [makeRoute(path, async (_, data) => Buffer.alloc(data.readUInt32BE(0), 1), limits)];
		const alice = await startNode({ loopback: true, routes: sized() });
		const bob = await startNode({ loopback: true, routes: sized() });
		await bob.service.dial(alice.url);
		const connection = bob.repository.get("127.0.0.1")!;
		const ask = async (requestSize: number, responseSize: number) => {
			const payload = Buffer.alloc(requestSize);
			payload.writeUInt32BE(responseSize, 0);

			return (await connection.request(path, payload)).payload.length;
		};

		assert.equal(await ask(constants.MAX_PAYLOAD, 4), 4);
		assert.equal(await ask(4, constants.MAX_PAYLOAD), constants.MAX_PAYLOAD);
		assert.equal(await ask(constants.MAX_PAYLOAD, constants.MAX_PAYLOAD), constants.MAX_PAYLOAD);
		assert.equal(connection.state, Enums.P2P.ConnectionState.Open);

		const client = await connectPeer(alice);
		client.send({ id: 1, path, payload: Buffer.alloc(constants.MAX_PAYLOAD + 1), type: "request" });

		assert.true(await client.waitClose());
		assert.true(alice.closeLine().includes(Enums.P2P.CloseReason.PayloadTooLarge), alice.closeLine());
	});

	it("should close the connection to a peer that lets a request time out", async () => {
		override({ REQUEST_TIMEOUT: 200 });
		const alice = await startNode({
			loopback: true,
			routes: [makeRoute("never", async () => new Promise(() => {}))],
		});
		const bob = await startNode({
			loopback: true,
			routes: [makeRoute("never", async () => new Promise(() => {}))],
		});
		await bob.service.dial(alice.url);
		const connection = bob.repository.get("127.0.0.1")!;

		const error = await connection.request("never", Buffer.alloc(0)).catch((error) => error);

		assert.equal(error.reason, Enums.P2P.CloseReason.RequestTimeout);
		await until(() => bob.repository.all().length === 0 && alice.repository.all().length === 0);
		assert.equal([bob.repository.all().length, alice.repository.all().length], [0, 0]);
	});
});
