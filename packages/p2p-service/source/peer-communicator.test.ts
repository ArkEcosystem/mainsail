import { Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { CloseReason, ConnectionState } from "@mainsail/p2p-websocket";
import { describe } from "@mainsail/test-runner";

import { PeerCommunicator } from "./peer-communicator";
import {
	GetApiNodes,
	GetBlocks,
	GetMessages,
	GetPeers,
	GetProposal,
	GetStatus,
	PostMessage,
	PostProposal,
} from "./routes/index.js";

const headers = {
	blockNumber: 1,
	round: 0,
	step: 0,
	validatorsSignedPrecommit: [],
	validatorsSignedPrevote: [],
};

describe<{
	communicator: PeerCommunicator;
	peer: any;
	connection: any;
	headerService: any;
	peerDisposer: any;
	logged: string[];
}>("PeerCommunicator", ({ it, assert, beforeEach, spy }) => {
	beforeEach((context) => {
		context.connection = {
			send: async () => ({ headers }),
			state: ConnectionState.Open,
		};
		context.peer = { connection: context.connection, ip: "1.1.1.1", setLatency: () => {} };
		context.headerService = { handle: () => {} };
		context.peerDisposer = { banPeer: () => {} };
		context.logged = [];

		const app = new Application();
		app.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue({ getRequired: (key: string) => ({ getBlocksTimeout: 30_000 })[key] })
			.whenTagged("plugin", "p2p-service");
		app.bind(Identifiers.P2P.Peer.Disposer).toConstantValue(context.peerDisposer);
		app.bind(Identifiers.P2P.Header.Service).toConstantValue(context.headerService);
		app.bind(Identifiers.P2P.Logger).toConstantValue({ debug: (message: string) => context.logged.push(message) });

		context.communicator = app.resolve(PeerCommunicator);
	});

	it("should send through the peer's connection and hand the response headers to the header service", async ({
		communicator,
		peer,
		connection,
		headerService,
	}) => {
		const send = spy(connection, "send");
		const handle = spy(headerService, "handle");
		const setLatency = spy(peer, "setLatency");

		await communicator.getStatus(peer);

		assert.equal(send.getCallArgs(0)[0], GetStatus);
		assert.equal(send.getCallArgs(0)[2], {});
		handle.calledWith(peer, headers);
		setLatency.calledOnce();
	});

	it("should ask a peer for its api nodes", async ({ communicator, peer, connection }) => {
		const send = spy(connection, "send");

		await communicator.getApiNodes(peer);

		assert.equal(send.getCallArgs(0)[0], GetApiNodes);
		assert.equal(send.getCallArgs(0)[1], {});
		assert.equal(send.getCallArgs(0)[2], {});
	});

	it("should give a batch of blocks the configured timeout", async ({ communicator, peer, connection }) => {
		const send = spy(connection, "send");

		await communicator.getBlocks(peer, { fromBlockNumber: 5 });

		assert.equal(send.getCallArgs(0)[0], GetBlocks);
		assert.equal(send.getCallArgs(0)[1], { fromBlockNumber: 5, limit: 400 });
		assert.equal(send.getCallArgs(0)[2], { timeout: 30_000 });
	});

	it("should give a single block the transport's timeout", async ({ communicator, peer, connection }) => {
		const send = spy(connection, "send");

		await communicator.getBlocks(peer, { fromBlockNumber: 5, limit: 1 });

		assert.equal(send.getCallArgs(0)[1], { fromBlockNumber: 5, limit: 1 });
		assert.equal(send.getCallArgs(0)[2], {});
	});

	it("should fail without an open connection instead of dialing", async ({ communicator, peer }) => {
		peer.connection.state = ConnectionState.Closed;

		const error = await communicator.getStatus(peer).catch((error) => error);

		assert.equal(error.reason, CloseReason.NotOpen);
	});

	it("should report a failed post to the disposer instead of throwing", async ({
		communicator,
		peer,
		connection,
		peerDisposer,
	}) => {
		connection.send = async () => {
			throw new Error("bad");
		};
		const banPeer = spy(peerDisposer, "banPeer");
		const send = spy(connection, "send");

		await communicator.postMessage(peer, Buffer.from("m"));

		assert.equal(send.getCallArgs(0)[0], PostMessage);
		assert.equal(banPeer.getCallArgs(0)[0], "1.1.1.1");
	});

	it("should post a message and a proposal as they are", async ({ communicator, peer, connection }) => {
		const send = spy(connection, "send");
		const message = Buffer.from("message");
		const proposal = Buffer.from("proposal");

		await communicator.postMessage(peer, message);
		await communicator.postProposal(peer, proposal);

		assert.equal(send.getCallArgs(0)[0], PostMessage);
		assert.equal(send.getCallArgs(0)[1], { message });
		assert.equal(send.getCallArgs(1)[0], PostProposal);
		assert.equal(send.getCallArgs(1)[1], { proposal });
	});

	it("should report a failed proposal post to the disposer instead of throwing", async ({
		communicator,
		peer,
		connection,
		peerDisposer,
	}) => {
		const error = new Error("bad");
		connection.send = async () => {
			throw error;
		};
		const banPeer = spy(peerDisposer, "banPeer");

		await communicator.postProposal(peer, Buffer.from("p"));

		banPeer.calledOnce();
		banPeer.calledWith("1.1.1.1", error);
	});

	it("should report a post to a peer without an open connection to the disposer as well", async ({
		communicator,
		peer,
		peerDisposer,
	}) => {
		peer.connection = undefined;
		const banPeer = spy(peerDisposer, "banPeer");

		await communicator.postMessage(peer, Buffer.from("m"));

		assert.equal(banPeer.getCallArgs(0)[1].reason, CloseReason.NotOpen);
		assert.equal(banPeer.getCallArgs(0)[1].message, "No open connection to 1.1.1.1");
	});

	it("should ask a peer for the proposal and for the messages of a round", async ({
		communicator,
		peer,
		connection,
	}) => {
		const send = spy(connection, "send");
		const proposalQuery = { blockNumber: 5, round: 1 };
		const messagesQuery = { ...proposalQuery, validatorsSignedPrecommit: [true], validatorsSignedPrevote: [false] };

		await communicator.getProposal(peer, proposalQuery);
		await communicator.getMessages(peer, messagesQuery);

		assert.equal(send.getCallArgs(0)[0], GetProposal);
		assert.equal(send.getCallArgs(0)[1], { query: proposalQuery });
		assert.equal(send.getCallArgs(0)[2], {});
		assert.equal(send.getCallArgs(1)[0], GetMessages);
		assert.equal(send.getCallArgs(1)[1], { query: messagesQuery });
		assert.equal(send.getCallArgs(1)[2], {});
	});

	it("should ask a peer for its peers, and say so", async ({ communicator, peer, connection, logged }) => {
		connection.send = async () => ({ headers, peers: [{ ip: "2.2.2.2", port: 4002 }] });
		const send = spy(connection, "send");

		const response = await communicator.getPeers(peer);

		assert.equal(send.getCallArgs(0)[0], GetPeers);
		assert.equal(send.getCallArgs(0)[1], {});
		assert.equal(response.peers, [{ ip: "2.2.2.2", port: 4002 }]);
		assert.equal(logged, ["Fetching a fresh peer list from 1.1.1.1"]);
	});

	it("should say when it asks a peer for its api nodes", async ({ communicator, peer, logged }) => {
		await communicator.getApiNodes(peer);

		assert.equal(logged, ["Fetching API nodes from 1.1.1.1"]);
	});

	it("should fail a request, and record nothing, when the request fails", async ({
		communicator,
		peer,
		connection,
		headerService,
	}) => {
		connection.send = async () => {
			throw new Error("timed out");
		};
		const handle = spy(headerService, "handle");
		const setLatency = spy(peer, "setLatency");

		await assert.rejects(() => communicator.getStatus(peer), "timed out");

		handle.neverCalled();
		setLatency.neverCalled();
	});
});
