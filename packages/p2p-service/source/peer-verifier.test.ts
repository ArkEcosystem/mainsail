import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { Enums, Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";
import { http, HttpError } from "@mainsail/utils";
import { createServer } from "node:http";

import { constants } from "./constants.js";
import { PeerVerifier } from "./peer-verifier.js";

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

const status = {
	config: { network: { nethash: "nethash" }, plugins: { "@mainsail/api-http": { port: 4003 } } },
	state: { blockNumber: 1 },
};

describe<{
	peerVerifier: PeerVerifier;
	communicator: any;
	peerDisposer: any;
	peer: any;
	stateStore: any;
	database: any;
	commitFactory: any;
	httpGet: any;
	settings: { transactionPoolPort: number };
	servers: Server[];
	serve: (handlers?: { server?: Handler; transactionPool?: Handler }) => Promise<void>;
	logged: string[];
}>("PeerVerifier", ({ it, assert, beforeEach, afterEach, spy, stub, nock }) => {
	const timeout = constants.PORT_CHECK_TIMEOUT;
	const upgradeRequired = { statusCode: 426, statusMessage: "Upgrade Required" };

	// The chain as we have it: the last block in the state, the ones before it in the database.
	const chain = [1, 2, 3, 4, 5].map((number) => ({ hash: `hash-${number}`, number }));
	const bytesOf = (block: { number: number }) => Buffer.from(`commit-${block.number}`);

	beforeEach((context) => {
		context.peer = { connection: { direction: Enums.P2P.Direction.Inbound }, ip: "1.1.1.1", port: 4000 };
		context.logged = [];
		context.stateStore = { getLastBlock: () => chain[4] };
		context.database = { getBlock: async (number: number) => chain[number - 1] };
		// A commit holds the block its bytes were made of.
		context.commitFactory = {
			fromBytes: async (bytes: Buffer) => ({ block: chain.find((block) => bytesOf(block).equals(bytes)) }),
		};
		context.communicator = { getBlocks: async () => ({ blocks: [] }), getStatus: async () => status };
		context.peerDisposer = { banPeer: () => {} };
		context.settings = { transactionPoolPort: 4007 };
		// The peer's p2p server and its transaction pool API answer, unless a test has it otherwise.
		context.httpGet = stub(http, "get").callsFake(async (url: string) => {
			if (url === "http://1.1.1.1:4000") {
				throw new HttpError(upgradeRequired as any);
			}

			return { statusCode: 200 };
		});
		context.servers = [];

		const listen = async (handler: Handler): Promise<number> => {
			const server = createServer(handler);
			await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
			context.servers.push(server);

			return (server.address() as AddressInfo).port;
		};

		// A peer on our chain at 127.0.0.1, with a p2p server and a transaction pool API that answer as
		// the real ones do, or as the test has them.
		context.serve = async ({ server, transactionPool } = {}) => {
			context.peer.ip = "127.0.0.1";
			context.peer.port = await listen(
				server ?? ((request, response) => response.writeHead(426, { Connection: "close" }).end()),
			);
			context.settings.transactionPoolPort = await listen(
				transactionPool ?? ((request, response) => response.end()),
			);
			context.communicator.getStatus = async () => ({ ...status, state: { blockNumber: 5 } });
			context.communicator.getBlocks = async () => ({ blocks: [bytesOf(chain[4])] });
			context.httpGet.restore();
			nock.enableNetConnect("127.0.0.1");
		};

		const app = new Application();
		app.bind(Identifiers.P2P.Peer.Communicator).toConstantValue(context.communicator);
		app.bind(Identifiers.P2P.Peer.Disposer).toConstantValue(context.peerDisposer);
		app.bind(Identifiers.Cryptography.Configuration).toConstantValue({
			getNetwork: () => ({ nethash: "nethash" }),
		});
		app.bind(Identifiers.State.Store).toConstantValue(context.stateStore);
		app.bind(Identifiers.Database.Service).toConstantValue(context.database);
		app.bind(Identifiers.Cryptography.Commit.Factory).toConstantValue(context.commitFactory);
		app.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue({ getRequired: () => context.settings.transactionPoolPort })
			.whenTagged("plugin", "p2p-service");
		app.bind(Identifiers.P2P.Logger).toConstantValue({
			debugExtra: (message: string) => context.logged.push(message),
		});

		context.peerVerifier = app.resolve(PeerVerifier);
	});

	afterEach(({ servers }) => {
		nock.disableNetConnect();
		constants.PORT_CHECK_TIMEOUT = timeout;

		for (const server of servers) {
			server.closeAllConnections();
			server.close();
		}
	});

	it("should fail and hand the error to the disposer when the status request fails", async ({
		peerVerifier,
		communicator,
		peerDisposer,
		peer,
	}) => {
		const error = new Error("boom");
		communicator.getStatus = async () => {
			throw error;
		};
		const banPeer = spy(peerDisposer, "banPeer");

		assert.false(await peerVerifier.verify(peer));

		banPeer.calledWith("1.1.1.1", error);
	});

	it("should fail a peer on another network", async ({ peerVerifier, communicator, peerDisposer, peer }) => {
		communicator.getStatus = async () => ({
			...status,
			config: { ...status.config, network: { nethash: "other" } },
		});
		const banPeer = spy(peerDisposer, "banPeer");

		assert.false(await peerVerifier.verify(peer));

		assert.equal(banPeer.getCallArgs(0)[1].message, "Invalid nethash");
	});

	it("should say why a peer failed", async ({ peerVerifier, communicator, peer, logged }) => {
		communicator.getStatus = async () => {
			throw new Error("boom");
		};

		await peerVerifier.verify(peer);

		assert.equal(logged, ["Peer 1.1.1.1 verification failed: boom"]);
	});

	it("should pass a peer at our height that has our last block, and take over its plugins", async ({
		peerVerifier,
		communicator,
		peerDisposer,
		peer,
	}) => {
		communicator.getStatus = async () => ({ ...status, state: { blockNumber: 5 } });
		communicator.getBlocks = async () => ({ blocks: [bytesOf(chain[4])] });
		const getBlocks = spy(communicator, "getBlocks");
		const banPeer = spy(peerDisposer, "banPeer");

		assert.true(await peerVerifier.verify(peer));

		getBlocks.calledWith(peer, { fromBlockNumber: 5, limit: 1 });
		assert.equal(peer.plugins, status.config.plugins);
		banPeer.neverCalled();
	});

	it("should ask a peer that is ahead of us for our last block", async ({ peerVerifier, communicator, peer }) => {
		communicator.getStatus = async () => ({ ...status, state: { blockNumber: 9 } });
		communicator.getBlocks = async () => ({ blocks: [bytesOf(chain[4])] });
		const getBlocks = spy(communicator, "getBlocks");

		assert.true(await peerVerifier.verify(peer));

		getBlocks.calledWith(peer, { fromBlockNumber: 5, limit: 1 });
	});

	it("should ask a peer that is behind us for its last block and compare it with ours from the database", async ({
		peerVerifier,
		communicator,
		database,
		peer,
	}) => {
		communicator.getStatus = async () => ({ ...status, state: { blockNumber: 3 } });
		communicator.getBlocks = async () => ({ blocks: [bytesOf(chain[2])] });
		const getBlocks = spy(communicator, "getBlocks");
		const getBlock = spy(database, "getBlock");

		assert.true(await peerVerifier.verify(peer));

		getBlocks.calledWith(peer, { fromBlockNumber: 3, limit: 1 });
		getBlock.calledWith(3);
	});

	it("should fail a peer that does not answer with exactly the one block", async ({
		peerVerifier,
		communicator,
		peerDisposer,
		peer,
	}) => {
		const banPeer = spy(peerDisposer, "banPeer");
		communicator.getStatus = async () => ({ ...status, state: { blockNumber: 5 } });

		communicator.getBlocks = async () => ({ blocks: [] });
		assert.false(await peerVerifier.verify(peer));

		communicator.getBlocks = async () => ({ blocks: [bytesOf(chain[4]), bytesOf(chain[4])] });
		assert.false(await peerVerifier.verify(peer));

		assert.equal(banPeer.getCallArgs(0)[1].message, "Failed to get blocks from peer");
		assert.equal(banPeer.getCallArgs(1)[1].message, "Failed to get blocks from peer");
		assert.undefined(peer.plugins);
	});

	it("should fail a peer that answers with another block than the one asked for", async ({
		peerVerifier,
		communicator,
		peerDisposer,
		peer,
	}) => {
		const banPeer = spy(peerDisposer, "banPeer");
		communicator.getStatus = async () => ({ ...status, state: { blockNumber: 5 } });
		communicator.getBlocks = async () => ({ blocks: [bytesOf(chain[3])] });

		assert.false(await peerVerifier.verify(peer));

		assert.equal(banPeer.getCallArgs(0)[1].message, "Received block does not match the requested block number");
	});

	it("should fail a peer on a different chain", async ({
		peerVerifier,
		communicator,
		commitFactory,
		peerDisposer,
		peer,
	}) => {
		const banPeer = spy(peerDisposer, "banPeer");
		communicator.getStatus = async () => ({ ...status, state: { blockNumber: 5 } });
		communicator.getBlocks = async () => ({ blocks: [bytesOf(chain[4])] });
		commitFactory.fromBytes = async () => ({ block: { hash: "another-hash", number: 5 } });

		assert.false(await peerVerifier.verify(peer));

		assert.equal(
			banPeer.getCallArgs(0)[1].message,
			"Received block does not match the requested hash. Peer is on a different chain.",
		);
	});

	it("should fail a peer whose block cannot be read", async ({
		peerVerifier,
		communicator,
		commitFactory,
		peerDisposer,
		peer,
	}) => {
		const banPeer = spy(peerDisposer, "banPeer");
		communicator.getStatus = async () => ({ ...status, state: { blockNumber: 5 } });
		communicator.getBlocks = async () => ({ blocks: [Buffer.from("garbage")] });
		commitFactory.fromBytes = async () => {
			throw new Error("Invalid commit");
		};

		assert.false(await peerVerifier.verify(peer));

		assert.equal(banPeer.getCallArgs(0)[1].message, "Invalid commit");
	});

	it("should fail a peer when we do not have the block to compare with", async ({
		peerVerifier,
		communicator,
		database,
		peerDisposer,
		peer,
	}) => {
		const banPeer = spy(peerDisposer, "banPeer");
		communicator.getStatus = async () => ({ ...status, state: { blockNumber: 3 } });
		communicator.getBlocks = async () => ({ blocks: [bytesOf(chain[2])] });
		database.getBlock = async () => undefined;

		assert.false(await peerVerifier.verify(peer));

		banPeer.calledOnce();
	});

	it("should ask the p2p server and the transaction pool API of an inbound peer on our chain", async ({
		peerVerifier,
		communicator,
		httpGet,
		peer,
	}) => {
		communicator.getStatus = async () => ({ ...status, state: { blockNumber: 5 } });
		communicator.getBlocks = async () => ({ blocks: [bytesOf(chain[4])] });

		assert.true(await peerVerifier.verify(peer));

		httpGet.calledTimes(2);
		assert.equal(httpGet.getCallArgs(0)[0], "http://1.1.1.1:4000");
		assert.equal(httpGet.getCallArgs(1)[0], "http://1.1.1.1:4007/api/configuration");
	});

	it("should ask only the transaction pool API of a peer we dialed", async ({
		peerVerifier,
		communicator,
		httpGet,
		peer,
	}) => {
		peer.connection.direction = Enums.P2P.Direction.Outbound;
		communicator.getStatus = async () => ({ ...status, state: { blockNumber: 5 } });
		communicator.getBlocks = async () => ({ blocks: [bytesOf(chain[4])] });

		assert.true(await peerVerifier.verify(peer));

		httpGet.calledOnce();
		assert.equal(httpGet.getCallArgs(0)[0], "http://1.1.1.1:4007/api/configuration");
	});

	it("should ask neither of a peer on another chain", async ({ peerVerifier, communicator, httpGet, peer }) => {
		communicator.getStatus = async () => ({ ...status, state: { blockNumber: 5 } });
		communicator.getBlocks = async () => ({ blocks: [bytesOf(chain[3])] });

		assert.false(await peerVerifier.verify(peer));

		httpGet.neverCalled();
	});

	it("should pass a peer whose p2p server and transaction pool API answer", async ({
		peerVerifier,
		peerDisposer,
		peer,
		serve,
	}) => {
		const requests: string[] = [];
		await serve({
			server: (request, response) => {
				requests.push(`server: ${request.method} ${request.url}`);
				response.writeHead(426, { Connection: "close", Upgrade: "websocket" }).end();
			},
			transactionPool: (request, response) => {
				requests.push(`transaction pool: ${request.method} ${request.url}`);
				response.setHeader("content-type", "application/json");
				response.end(JSON.stringify({ data: {} }));
			},
		});
		const banPeer = spy(peerDisposer, "banPeer");

		assert.true(await peerVerifier.verify(peer));

		assert.equal(requests, ["server: GET /", "transaction pool: GET /api/configuration"]);
		banPeer.neverCalled();
	});

	it("should pass a peer whose p2p server and transaction pool API each take longer than a second and a half", async ({
		peerVerifier,
		peer,
		serve,
	}) => {
		await serve({
			server: (request, response) => setTimeout(() => response.writeHead(426).end(), 1700),
			transactionPool: (request, response) => setTimeout(() => response.end(), 1700),
		});

		assert.true(await peerVerifier.verify(peer));
	});

	it("should fail a peer with nothing listening on the p2p port, without asking its transaction pool API", async ({
		peerVerifier,
		peerDisposer,
		peer,
		serve,
		servers,
	}) => {
		let asked = false;
		await serve({ transactionPool: () => (asked = true) });
		await new Promise((resolve) => servers[0].close(resolve));
		const banPeer = spy(peerDisposer, "banPeer");

		assert.false(await peerVerifier.verify(peer));

		assert.match(banPeer.getCallArgs(0)[1].message, /^P2P server is not reachable: connect ECONNREFUSED/);
		assert.false(asked);
		assert.undefined(peer.plugins);
	});

	it("should fail a peer whose p2p port answers a request instead of asking for an upgrade", async ({
		peerVerifier,
		peerDisposer,
		peer,
		serve,
	}) => {
		await serve({ server: (request, response) => response.end("hello") });
		const banPeer = spy(peerDisposer, "banPeer");

		assert.false(await peerVerifier.verify(peer));

		assert.equal(
			banPeer.getCallArgs(0)[1].message,
			"P2P server is not reachable: the port does not ask for a WebSocket upgrade",
		);
	});

	it("should fail a peer whose p2p port answers with another error", async ({
		peerVerifier,
		peerDisposer,
		peer,
		serve,
	}) => {
		await serve({ server: (request, response) => response.writeHead(404).end() });
		const banPeer = spy(peerDisposer, "banPeer");

		assert.false(await peerVerifier.verify(peer));

		assert.equal(banPeer.getCallArgs(0)[1].message, "P2P server is not reachable: Not Found");
	});

	it("should fail a peer whose p2p port does not answer in time", async ({
		peerVerifier,
		peerDisposer,
		peer,
		serve,
	}) => {
		await serve({ server: () => {} });
		constants.PORT_CHECK_TIMEOUT = 50;
		const banPeer = spy(peerDisposer, "banPeer");

		assert.false(await peerVerifier.verify(peer));

		assert.match(
			banPeer.getCallArgs(0)[1].message,
			/^P2P server is not reachable: (The operation was aborted|Request timed out)/,
		);
	});

	it("should pass a peer whose transaction pool API limits our requests", async ({ peerVerifier, peer, serve }) => {
		await serve({ transactionPool: (request, response) => response.writeHead(429).end() });

		assert.true(await peerVerifier.verify(peer));
	});

	it("should fail a peer with nothing listening on the port of the transaction pool API", async ({
		peerVerifier,
		peerDisposer,
		peer,
		serve,
		servers,
	}) => {
		await serve();
		await new Promise((resolve) => servers[1].close(resolve));
		const banPeer = spy(peerDisposer, "banPeer");

		assert.false(await peerVerifier.verify(peer));

		assert.match(banPeer.getCallArgs(0)[1].message, /^Transaction pool API is not reachable: connect ECONNREFUSED/);
		assert.undefined(peer.plugins);
	});

	it("should fail a peer whose transaction pool API answers with an error", async ({
		peerVerifier,
		peerDisposer,
		peer,
		serve,
	}) => {
		await serve({ transactionPool: (request, response) => response.writeHead(404).end() });
		const banPeer = spy(peerDisposer, "banPeer");

		assert.false(await peerVerifier.verify(peer));

		assert.equal(banPeer.getCallArgs(0)[1].message, "Transaction pool API is not reachable: Not Found");
	});

	it("should fail a peer whose transaction pool API does not answer in time", async ({
		peerVerifier,
		peerDisposer,
		peer,
		serve,
	}) => {
		await serve({ transactionPool: () => {} });
		constants.PORT_CHECK_TIMEOUT = 50;
		const banPeer = spy(peerDisposer, "banPeer");

		assert.false(await peerVerifier.verify(peer));

		assert.match(
			banPeer.getCallArgs(0)[1].message,
			/^Transaction pool API is not reachable: (The operation was aborted|Request timed out)/,
		);
	});

	it("should fail a peer whose transaction pool API answers with more than a configuration holds", async ({
		peerVerifier,
		peerDisposer,
		peer,
		serve,
	}) => {
		await serve({
			transactionPool: (request, response) =>
				response.end("x".repeat(constants.PORT_CHECK_MAX_RESPONSE_BYTES + 1)),
		});
		const banPeer = spy(peerDisposer, "banPeer");

		assert.false(await peerVerifier.verify(peer));

		assert.equal(banPeer.getCallArgs(0)[1].message, "Transaction pool API is not reachable: response too large");
	});
});
