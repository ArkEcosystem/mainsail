import { describe } from "@mainsail/test-runner";
import { once } from "node:events";

import { constants } from "../source/constants.js";
import {
	cleanup,
	Client,
	connectPeer,
	makeRoute,
	nextSource,
	override,
	sleep,
	startNode,
	tcp,
	until,
} from "../test/helpers/transport.js";

describe("Transport: sockets and shutdown", ({ it, assert, beforeAll, afterAll, afterEach, nock }) => {
	// Real sockets on both ends: the stand-ins the interception of HTTP puts in do not behave like them.
	beforeAll(() => nock.restore());
	afterAll(() => nock.activate());
	afterEach(cleanup);

	it("should answer plain HTTP with 426 and close", async () => {
		const node = await startNode();
		const socket = await tcp(node.port);

		socket.write("GET / HTTP/1.1\r\nHost: node\r\n\r\n");
		const [answer] = await once(socket, "data");

		assert.true(answer.toString().startsWith("HTTP/1.1 426"));
		assert.true(await until(() => socket.destroyed));
	});

	it("should drop a socket that has not asked for the upgrade within the connect timeout", async () => {
		override({ CONNECT_CHECK_INTERVAL: 50, CONNECT_TIMEOUT: 300 });
		const node = await startNode();

		const silent = await tcp(node.port);
		const halfRequest = await tcp(node.port, { write: "GET / HTTP/1.1\r\nHost: " });
		const halfUpgrade = await tcp(node.port, {
			write: "GET / HTTP/1.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n",
		});
		assert.equal(await node.held(), 3);

		assert.true(await until(() => silent.destroyed && halfRequest.destroyed && halfUpgrade.destroyed, 2000));
		assert.equal(await node.held(), 0);
	});

	it("should hold only so many sockets for one address, whatever the address does with them", async () => {
		const node = await startNode();
		const source = nextSource();

		const held = [];
		for (let index = 0; index < constants.MAX_SOCKETS_PER_ADDRESS; index++) {
			held.push(await tcp(node.port, { source }));
		}
		const flood = await Promise.all(Array.from({ length: 50 }, async () => tcp(node.port, { source })));

		assert.true(await until(() => flood.every((socket) => socket.destroyed)));
		assert.true(held.every((socket) => !socket.destroyed));
		assert.equal(await node.held(), constants.MAX_SOCKETS_PER_ADDRESS);

		// Another address is not kept out by it, and the address itself may still connect with what it has left.
		const other = await connectPeer(node);
		assert.equal((await other.request("echo", Buffer.from("hi"), 1)).statusCode, 200);
		held.pop()!.destroy();
		await until(async () => (await node.held()) === constants.MAX_SOCKETS_PER_ADDRESS);
		const peer = await connectPeer(node, source);
		assert.equal((await peer.request("echo", Buffer.from("hi"), 1)).statusCode, 200);
	});

	it("should hold no more sockets in all than its inbound connections and the pending ones on top", async () => {
		override({ MAX_PENDING_SOCKETS: 5 });
		const node = await startNode({ server: { maxInboundConnections: 1 } });
		const peer = await connectPeer(node);

		// Three addresses with four sockets each, where five more is all the server takes.
		const flood = [];
		for (const source of [nextSource(), nextSource(), nextSource()]) {
			for (let index = 0; index < constants.MAX_SOCKETS_PER_ADDRESS; index++) {
				flood.push(await tcp(node.port, { source }));
			}
		}

		assert.true(await until(() => flood.filter((socket) => socket.destroyed).length === 7));
		assert.equal(await node.held(), 6);
		// The peer that was connected is not touched by it.
		assert.equal((await peer.request("echo", Buffer.from("hi"), 1)).statusCode, 200);
	});

	it("should stop at once with sockets in every state, and wait for a deaf peer only the close timeout", async () => {
		override({ CLOSE_TIMEOUT: 200 });
		const states: [string, (node: Awaited<ReturnType<typeof startNode>>) => Promise<unknown>][] = [
			["a socket that never sent a byte", async (node) => tcp(node.port)],
			["a socket with half a request", async (node) => tcp(node.port, { write: "GET / HTTP/1.1\r\nHost: " })],
			[
				"a hundred sockets that never sent a byte",
				async (node) => Promise.all(Array.from({ length: 100 }, async () => tcp(node.port))),
			],
			["an upgraded socket that never said hello", async (node) => Client.connect(node.port)],
			[
				"a peer in the middle of a request",
				async (node) =>
					(await connectPeer(node)).send({ id: 1, path: "slow", payload: Buffer.alloc(0), type: "request" }),
			],
			["a peer that does not answer the close", async (node) => (await connectPeer(node)).ws.pause()],
		];

		for (const [name, prepare] of states) {
			const node = await startNode({
				routes: [
					makeRoute("slow", async (_, data) => {
						await sleep(5000);

						return data;
					}),
				],
			});
			await prepare(node);
			await sleep(50);
			const begun = Date.now();

			// Raced against a second, so that a stop that hangs fails the test instead of the run.
			const stopped = await Promise.race([
				node.service.dispose().then(() => true),
				sleep(1000).then(() => false),
			]);

			assert.true(stopped, `${name}: still stopping after ${Date.now() - begun} ms`);
			assert.false(node.http().listening, name);
			assert.equal(node.repository.all().length, 0, name);
		}
	});
});
