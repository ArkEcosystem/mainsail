import { Enums } from "@mainsail/constants";
import { describe } from "@mainsail/test-runner";

import { constants } from "../source/constants.js";
import {
	cleanup,
	Client,
	connectPeer,
	hello,
	nextSource,
	override,
	sleep,
	startNode,
	startTcpServer,
	until,
} from "../test/helpers/transport.js";

describe("Transport: connecting", ({ it, assert, beforeAll, afterAll, afterEach, nock }) => {
	// Real sockets on both ends: the stand-ins the interception of HTTP puts in do not behave like them.
	beforeAll(() => nock.restore());
	afterAll(() => nock.activate());
	afterEach(cleanup);

	it("should accept a dialer that says hello and answer its request", async () => {
		const node = await startNode();
		const client = await Client.connect(node.port);

		assert.true(await client.handshake());
		const response = await client.request("echo", Buffer.from("hi"), 1);

		assert.equal(response.statusCode, 200);
		assert.equal(response.payload.toString(), "hi");
		assert.equal(node.repository.get(client.source)?.state, Enums.P2P.ConnectionState.Open);
	});

	it("should connect two nodes that then ask each other over the one connection", async () => {
		const alice = await startNode({ loopback: true });
		const bob = await startNode({ loopback: true });

		await bob.service.dial(alice.url);

		const fromBob = bob.repository.get("127.0.0.1")!;
		const fromAlice = alice.repository.get("127.0.0.1")!;
		assert.equal((await fromBob.request("echo", Buffer.from("to alice"))).payload.toString(), "to alice");
		assert.equal((await fromAlice.request("echo", Buffer.from("to bob"))).payload.toString(), "to bob");
		assert.equal(fromBob.remoteVersion, "0.0.1");
	});

	it("should tell a dialer it refuses why", async () => {
		const node = await startNode({ server: { maxInboundConnections: 3, maxSameSubnetConnections: 2 } });
		const refusal = async (source: string, version = "0.0.1"): Promise<string | undefined> => {
			const client = await Client.connect(node.port, source);
			await client.handshake(version);
			await client.waitClose();

			return client.rejection();
		};

		// The software: outside the versions we connect with, or not a version as it stands.
		assert.equal(await refusal(nextSource(), "9.9.9"), Enums.P2P.CloseReason.VersionMismatch);
		assert.equal(await refusal(nextSource(), "\n0.0.1"), Enums.P2P.CloseReason.VersionMismatch);

		// The address: connected already, then its subnet at its limit, then the node at its own.
		const first = await connectPeer(node, "127.240.1.1");
		assert.equal(await refusal(first.source), Enums.P2P.CloseReason.DuplicatePeer);
		await connectPeer(node, "127.240.1.2");
		assert.equal(await refusal("127.240.1.3"), Enums.P2P.CloseReason.Full);
		await connectPeer(node, "127.240.2.1");
		assert.equal(await refusal("127.240.3.1"), Enums.P2P.CloseReason.Full);

		assert.equal(node.repository.all().length, 3);
	});

	it("should refuse the address of a socket that sent no hello, until its ban is over", async () => {
		override({ HANDSHAKE_TIMEOUT: 100 });
		const node = await startNode({ server: { banTime: 0.01 } });

		const silent = await Client.connect(node.port);
		assert.true(await silent.waitClose());

		const back = await Client.connect(node.port, silent.source);
		await back.handshake();
		await back.waitClose();
		assert.equal(back.rejection(), Enums.P2P.CloseReason.Banned);
		assert.true(node.service.isBanned(silent.source));

		await sleep(700);
		const peer = await connectPeer(node, silent.source);
		assert.equal(node.repository.get(silent.source)?.state, Enums.P2P.ConnectionState.Open);

		// A connection that got through its hello costs the address nothing when it closes.
		peer.destroy();
		await until(() => !node.repository.has(silent.source));
		await connectPeer(node, silent.source);
		assert.equal(node.repository.get(silent.source)?.state, Enums.P2P.ConnectionState.Open);
	});

	it("should refuse a dialer that speaks another version of the protocol", async () => {
		const node = await startNode();
		const client = await Client.connect(node.port);

		client.send(hello("0.0.1", constants.PROTOCOL_VERSION + 1));

		assert.true(await client.waitClose());
		assert.equal(client.rejection(), Enums.P2P.CloseReason.VersionMismatch);
		assert.false(node.repository.has(client.source));
	});

	it("should close the connection of a peer that breaks the protocol, and stay well", async () => {
		const node = await startNode();
		const violations: [string, (client: Client) => void, boolean][] = [
			[
				"a request before the hello",
				(client) => client.send({ id: 1, path: "echo", payload: Buffer.alloc(0), type: "request" }),
				false,
			],
			["a frame that is no frame", (client) => client.ws.send(Buffer.from([9, 9, 9])), true],
			["a second hello", (client) => client.send(hello()), true],
			[
				"a request for a path we do not have",
				(client) => client.send({ id: 1, path: "nope", payload: Buffer.alloc(0), type: "request" }),
				true,
			],
			[
				"a response to a request we never sent",
				(client) => client.send({ id: 7, payload: Buffer.alloc(0), statusCode: 200, type: "response" }),
				true,
			],
			["a pong nobody asked for", (client) => client.ws.pong(), true],
			["a text frame", (client) => client.ws.send("hello"), true],
		];

		for (const [name, violate, afterHandshake] of violations) {
			const client = await Client.connect(node.port);
			if (afterHandshake) {
				await client.handshake();
			}

			violate(client);

			assert.true(await client.waitClose(), name);
			await until(() => !node.repository.has(client.source));
			assert.false(node.repository.has(client.source), name);
			assert.true(node.closeLine().includes("protocolError"), `${name}: ${node.closeLine()}`);
		}

		const healthy = await connectPeer(node);
		assert.equal((await healthy.request("echo", Buffer.from("hi"), 1)).statusCode, 200);
	});

	it("should drop an upgraded socket that does not say hello within the handshake timeout", async () => {
		override({ HANDSHAKE_TIMEOUT: 200 });
		const node = await startNode();
		const client = await Client.connect(node.port);
		const begun = Date.now();

		assert.true(await client.waitClose());

		assert.true(Date.now() - begun >= 190);
		assert.true(node.closeLine().includes(Enums.P2P.CloseReason.HandshakeTimeout));
	});

	it("should end two dials that cross with one connection between the nodes", async () => {
		// The dial that lost waits a random time within these before it looks again.
		override({ DIAL_RETRY_MAX_DELAY: 60, DIAL_RETRY_MIN_DELAY: 20 });
		const alice = await startNode({ loopback: true });
		const bob = await startNode({ loopback: true });

		const rounds = 5;
		let crossedAgain = 0;

		for (let round = 0; round < rounds; round++) {
			const results = await Promise.allSettled([bob.service.dial(alice.url), alice.service.dial(bob.url)]);

			// The pauses are random, so now and then both end together and the second dials cross too. Then
			// both are refused as duplicates and, once the refused sockets are gone, the next dial connects.
			if (results.every((result) => result.status === "rejected")) {
				assert.equal(
					results.map((result) => (result as PromiseRejectedResult).reason.reason),
					[Enums.P2P.CloseReason.DuplicatePeer, Enums.P2P.CloseReason.DuplicatePeer],
				);
				await until(() => alice.repository.all().length === 0 && bob.repository.all().length === 0);
				assert.equal([alice.repository.all().length, bob.repository.all().length], [0, 0]);
				crossedAgain++;

				await bob.service.dial(alice.url);
			} else {
				assert.equal(
					results.map((result) => result.status),
					["fulfilled", "fulfilled"],
				);
			}

			await until(() => alice.repository.all().length === 1 && bob.repository.all().length === 1);
			assert.equal([alice.repository.all().length, bob.repository.all().length], [1, 1]);
			assert.equal((await bob.repository.get("127.0.0.1")!.request("echo", Buffer.from("hi"))).statusCode, 200);

			await Promise.all(
				[...alice.repository.all(), ...bob.repository.all()].map(async (connection) => connection.close()),
			);
			await until(() => alice.repository.all().length === 0 && bob.repository.all().length === 0);
		}

		// The second dial is what settles a crossing: it cannot have failed in every round.
		assert.true(crossedAgain < rounds);
	});

	it("should give up a dial that a server keeps alive without ever completing the upgrade", async () => {
		override({ CONNECT_TIMEOUT: 300 });
		const node = await startNode();
		// Writes the next piece every 50 ms: often enough to look alive for as long as it likes.
		const drip = (pieces: (index: number) => string) => (socket: any) => {
			let index = 0;
			const timer = setInterval(() => socket.writable && socket.write(pieces(index++)), 50);
			socket.on("close", () => clearInterval(timer));
		};
		const upgrade = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n";
		const servers: [string, (socket: any) => void][] = [
			["answers `102 Processing` again and again", drip(() => "HTTP/1.1 102 Processing\r\n\r\n")],
			["sends its answer one byte at a time", drip((index) => upgrade[index] ?? "")],
			["accepts and says nothing", () => {}],
		];

		for (const [name, serve] of servers) {
			const url = await startTcpServer(serve);
			const begun = Date.now();

			const error = await node.service.dial(url).catch((error) => error);

			assert.equal(error.reason, Enums.P2P.CloseReason.SocketError, name);
			assert.equal(error.message, "Socket did not open within 300 ms", name);
			assert.true(Date.now() - begun < 1500, name);
		}

		await until(() => node.repository.all().length === 0);
		assert.equal(node.repository.all().length, 0);
	});

	it("should fail a dial at once when the server hangs up", async () => {
		const node = await startNode();
		const url = await startTcpServer((socket) => socket.destroy());

		const error = await node.service.dial(url).catch((error) => error);

		assert.equal(error.reason, Enums.P2P.CloseReason.SocketError);
		assert.equal(node.repository.all().length, 0);
	});

	it("should keep an idle connection alive with the heartbeat and drop a dialer that stops pinging", async () => {
		override({ HEARTBEAT_INTERVAL: 200, HEARTBEAT_TIMEOUT: 600 });
		const alice = await startNode({ loopback: true });
		const bob = await startNode({ loopback: true });
		await bob.service.dial(alice.url);
		const silent = await connectPeer(alice);
		const beating = await connectPeer(alice);
		beating.startPings(200);

		await sleep(1500);

		// The node that dialed pinged on the beat, and so did the one client; the other never did.
		assert.equal(bob.repository.get("127.0.0.1")?.state, Enums.P2P.ConnectionState.Open);
		assert.equal(alice.repository.get("127.0.0.1")?.state, Enums.P2P.ConnectionState.Open);
		assert.false(beating.closed);
		assert.true(silent.closed);
		assert.true(
			alice.logs.some(
				(line) => line.includes(silent.source) && line.includes(Enums.P2P.CloseReason.HeartbeatTimeout),
			),
		);
	});
});
