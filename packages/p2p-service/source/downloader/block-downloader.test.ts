import { Enums, Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { sleep } from "@mainsail/utils";

import { describe } from "@mainsail/test-runner";
import { constants } from "../constants.js";
import { downloadCooldown } from "../../test/helpers/peer.js";
import { PendingCommits } from "../pending-commits.js";
import { getBlocksBudget } from "../routes/get-blocks.js";
import { BlockDownloader } from "./block-downloader.js";

describe<{
	app: Application;
	downloader: BlockDownloader;
	pendingCommits: PendingCommits;
}>("BlockDownloader", ({ it, assert, beforeEach, stub, clock }) => {
	const communicator = { getBlocks: async () => ({ blocks: [] }) };
	const repository = { getActivePeers: () => [] };
	const peerDisposer = { banPeer: () => {} };
	const maxPayload = 2_097_152;
	const configuration = { getMilestone: () => ({ block: { maxPayload } }) };
	// One slice per batch: every batch fits into the round that starts at its first block.
	const roundCalculator = { calculateRound: () => ({ maxValidators: 400, roundHeight: 1 }) };
	const stateStore = { getBlockNumber: () => 0, getLastBlock: () => ({ hash: "hash0" }) };
	const commitProcessor = {
		hasValidSignature: async () => true,
		process: async () => Enums.Consensus.ProcessorResult.Accepted,
	};
	// Blocks are one-byte buffers carrying their block number.
	const commitFactory = {
		fromBytes: async (buffer: Buffer) => ({ block: { hash: `hash${buffer[0]}`, number: buffer[0] } }),
	};
	const logger = { debug: () => {}, error: () => {}, info: () => {}, warning: () => {} };

	// Every peer has an address of its own unless a test names one: a peer is asked for one batch at a time.
	let peers = 0;
	const makePeer = (blockNumber: number, ip = `1.2.3.${++peers}`) => ({
		...downloadCooldown,
		header: { blockNumber },
		ip,
	});
	const makeBlock = (number: number, size = 1): Buffer => {
		const buffer = Buffer.alloc(size);
		buffer[0] = number;
		return buffer;
	};

	// The block numbers consensus would find pending right now, probed over the range the tests use.
	const pendingBlockNumbers = (pendingCommits: PendingCommits): number[] =>
		[1, 2, 3, 4].filter((number) => pendingCommits.has(number));

	// Accepts every commit and records, per block number, which block numbers were pending while it was
	// processed. That is the moment consensus starts the next round and asks the pending commits.
	const recordPendingWhileProcessing = (pendingCommits: PendingCommits): Record<number, number[]> => {
		const pendingWhileProcessing: Record<number, number[]> = {};

		stub(commitProcessor, "process").callsFake(async (commit: any) => {
			pendingWhileProcessing[commit.block.number] = pendingBlockNumbers(pendingCommits);
			return Enums.Consensus.ProcessorResult.Accepted;
		});

		return pendingWhileProcessing;
	};

	beforeEach((context) => {
		peers = 0;

		context.app = new Application();
		// The real store: the tests below check what consensus would see in it while a commit is processed.
		context.pendingCommits = context.app.resolve(PendingCommits);

		context.app.bind(Identifiers.P2P.Peer.Communicator).toConstantValue(communicator);
		context.app.bind(Identifiers.P2P.Peer.Repository).toConstantValue(repository);
		context.app.bind(Identifiers.P2P.Peer.Disposer).toConstantValue(peerDisposer);
		context.app.bind(Identifiers.Cryptography.Configuration).toConstantValue(configuration);
		context.app.bind(Identifiers.BlockchainUtils.RoundCalculator).toConstantValue(roundCalculator);
		context.app.bind(Identifiers.State.Store).toConstantValue(stateStore);
		context.app.bind(Identifiers.P2P.PendingCommits).toConstantValue(context.pendingCommits);
		context.app.bind(Identifiers.Consensus.Processor.Commit).toConstantValue(commitProcessor);
		context.app.bind(Identifiers.Cryptography.Commit.Factory).toConstantValue(commitFactory);
		context.app.bind(Identifiers.Services.Log.Service).toConstantValue(logger);

		context.downloader = context.app.resolve(BlockDownloader);
	});

	it("#download - should request the expected ranges", ({ downloader }) => {
		const getBlocks = stub(communicator, "getBlocks").returnValue(new Promise(() => {}));

		// Stored blocks end at peer height - 1; the first job starts after our stored block (0).
		const peer = makePeer(3);
		downloader.download(peer);
		getBlocks.calledWith(peer, { fromBlockNumber: 1, limit: 2 });

		// The next job continues after the last requested block and is capped at 400 blocks.
		const farAhead = makePeer(1000);
		downloader.download(farAhead);
		getBlocks.calledWith(farAhead, { fromBlockNumber: 3, limit: 400 });

		assert.true(downloader.isDownloading());
	});

	it("#download - should ask a peer for one batch at a time, and again once that has arrived", async ({
		downloader,
	}) => {
		// Blocks above 255 need two bytes.
		const makeWideBlock = (number: number): Buffer => {
			const buffer = Buffer.alloc(2);
			buffer.writeUInt16BE(number, 0);
			return buffer;
		};
		stub(commitFactory, "fromBytes").callsFake(async (buffer: Buffer) => {
			const number = buffer.readUInt16BE(0);
			return { block: { hash: `hash${number}`, number } };
		});
		const requests: { resolve: any }[] = [];
		const getBlocks = stub(communicator, "getBlocks").callsFake(
			() => new Promise((resolve) => requests.push({ resolve })),
		);
		// Says it is far ahead, which is only its word: it is not given every batch on the strength of it.
		const farAhead = makePeer(100_000);
		const other = makePeer(100_000);

		downloader.download(farAhead);
		downloader.download(farAhead);
		downloader.download(farAhead);
		getBlocks.calledTimes(1);

		// The next range goes to the next peer that has it.
		downloader.download(other);
		getBlocks.calledTimes(2);
		getBlocks.calledWith(other, { fromBlockNumber: 401, limit: 400 });

		// Its batch has arrived: it may be asked again, while the other is still awaited.
		requests[0].resolve({ blocks: Array.from({ length: 400 }, (_, index) => makeWideBlock(index + 1)) });
		await sleep(50);
		downloader.download(other);
		downloader.download(farAhead);

		getBlocks.calledTimes(3);
		getBlocks.calledWith(farAhead, { fromBlockNumber: 801, limit: 400 });
	});

	it("#download - should not replay a job with a peer that is still being asked for a batch", async ({
		downloader,
	}) => {
		const requests: { reject: any }[] = [];
		const getBlocks = stub(communicator, "getBlocks").callsFake(
			() => new Promise((_, reject) => requests.push({ reject })),
		);
		const first = makePeer(100_000);
		const busy = makePeer(100_000);
		stub(repository, "getActivePeers").returnValue([busy]);

		// Jobs for blocks 1-400 and 401-800; the first fails while the second is still awaited, and the
		// peer of the second is the only one left that could take it.
		downloader.download(first);
		downloader.download(busy);
		requests[0].reject(new Error("boom"));
		await sleep(10);

		// It is not asked for a second batch: with nobody to replay it, the queue is given up from there.
		getBlocks.calledTimes(2);
		assert.false(downloader.isDownloading());
	});

	it("#download - should not download when the peer has nothing new", ({ downloader }) => {
		const getBlocks = stub(communicator, "getBlocks");

		downloader.download(makePeer(0));
		downloader.download(makePeer(1));

		getBlocks.neverCalled();
		assert.false(downloader.isDownloading());
	});

	it("#download - should not exceed the job cap", ({ downloader }) => {
		const getBlocks = stub(communicator, "getBlocks").returnValue(new Promise(() => {}));

		for (let index = 0; index < 12; index++) {
			downloader.download(makePeer(100_000));
		}

		getBlocks.calledTimes(10);
	});

	it("#download - should process a successful batch and continue with the next job", async ({ downloader }) => {
		const getBlocks = stub(communicator, "getBlocks")
			.resolvedValueNth(0, { blocks: [makeBlock(1), makeBlock(2)] })
			.resolvedValueNth(1, { blocks: [makeBlock(3)] });
		const process = stub(commitProcessor, "process").resolvedValue(Enums.Consensus.ProcessorResult.Accepted);
		const banPeer = stub(peerDisposer, "banPeer");

		downloader.download(makePeer(3));
		downloader.download(makePeer(4));
		assert.true(downloader.isDownloading());

		await sleep(10);

		process.calledTimes(3);
		banPeer.neverCalled();
		assert.false(downloader.isDownloading());
		getBlocks.calledTimes(2);
	});

	it("#download - should keep the later commits of a verified slice pending while each commit is processed", async ({
		downloader,
		pendingCommits,
	}) => {
		stub(communicator, "getBlocks").resolvedValue({ blocks: [makeBlock(1), makeBlock(2), makeBlock(3)] });
		const pendingWhileProcessing = recordPendingWhileProcessing(pendingCommits);

		// Job for blocks 1-3; the default round calculator verifies them as one slice.
		downloader.download(makePeer(4));
		await sleep(10);

		// While block 1 is processed, blocks 2 and 3 are pending: consensus starting round 2/0 finds block 2 and
		// does not propose. The commit being processed is never pending itself, and nothing is left at the end.
		assert.equal(pendingWhileProcessing, { 1: [2, 3], 2: [3], 3: [] });
		assert.equal(pendingBlockNumbers(pendingCommits), []);
		assert.false(downloader.isDownloading());
	});

	it("#download - should not keep commits pending before their slice is verified", async ({
		downloader,
		pendingCommits,
	}) => {
		// The downloader verifies and processes one round at a time. With rounds of two blocks, blocks 1-2 are
		// processed before the signatures of blocks 3-4 are even checked.
		stub(roundCalculator, "calculateRound").callsFake((number: number) =>
			number <= 2 ? { maxValidators: 2, roundHeight: 1 } : { maxValidators: 2, roundHeight: 3 },
		);
		stub(communicator, "getBlocks").resolvedValue({
			blocks: [makeBlock(1), makeBlock(2), makeBlock(3), makeBlock(4)],
		});
		const pendingWhileProcessing = recordPendingWhileProcessing(pendingCommits);

		// Job for blocks 1-4.
		downloader.download(makePeer(5));
		await sleep(10);

		// Block 3 is not pending while block 2 is processed: its signature is unchecked, so it must not make
		// consensus skip a proposal. It becomes pending only with its own slice.
		assert.equal(pendingWhileProcessing, { 1: [2], 2: [], 3: [4], 4: [] });
		assert.false(downloader.isDownloading());
	});

	it("#download - should drop the pending commits when processing the slice fails", async ({
		downloader,
		pendingCommits,
	}) => {
		stub(communicator, "getBlocks").resolvedValue({ blocks: [makeBlock(1), makeBlock(2), makeBlock(3)] });
		stub(commitProcessor, "process").resolvedValue(Enums.Consensus.ProcessorResult.Invalid);
		const banPeer = stub(peerDisposer, "banPeer");

		downloader.download(makePeer(4));
		await sleep(10);

		// Blocks 2 and 3 were pending when block 1 failed; nothing may claim they are decided any longer.
		banPeer.calledOnce();
		assert.equal(pendingBlockNumbers(pendingCommits), []);
		assert.false(downloader.isDownloading());
	});

	it("#download - should ban the peer and replay with another peer when the request fails", async ({
		downloader,
	}) => {
		let calls = 0;
		const getBlocks = stub(communicator, "getBlocks").callsFake(() =>
			++calls === 1 ? Promise.reject(new Error("boom")) : new Promise(() => {}),
		);
		const banPeer = stub(peerDisposer, "banPeer");
		stub(repository, "getActivePeers").returnValue([makePeer(1000, "2.2.2.2")]);

		downloader.download(makePeer(3));
		await sleep(10);

		banPeer.calledOnce();
		getBlocks.calledTimes(2);
		assert.true(downloader.isDownloading());
	});

	it("#download - should not replay the job with the peer whose request failed, even when it is the only one", async ({
		downloader,
	}) => {
		// The peer is still with us, as after a request our own queue had no room for. Replaying the job
		// with it right away would fail the same way, over and over, without ever yielding.
		const peer = makePeer(3);
		stub(repository, "getActivePeers").returnValue([peer]);
		const getBlocks = stub(communicator, "getBlocks").rejectedValue(new Error("requests already queued"));

		downloader.download(peer);
		await sleep(10);

		getBlocks.calledOnce();
		assert.false(downloader.isDownloading());
	});

	it("#download - should replay the job with another peer although the peer whose request failed is still with us", async ({
		downloader,
	}) => {
		const peer = makePeer(3);
		const other = makePeer(1000, "2.2.2.2");
		stub(repository, "getActivePeers").returnValue([peer, other]);
		const getBlocks = stub(communicator, "getBlocks").callsFake((from: { ip: string }) =>
			from.ip === peer.ip ? Promise.reject(new Error("requests already queued")) : new Promise(() => {}),
		);

		downloader.download(peer);
		await sleep(10);

		getBlocks.calledTimes(2);
		assert.equal(getBlocks.getCallArgs(1)[0], other);
		assert.true(downloader.isDownloading());
	});

	it("#download - should not pass a job back and forth between peers whose requests fail", async ({ downloader }) => {
		const peer = makePeer(3);
		const other = makePeer(1000, "2.2.2.2");
		stub(repository, "getActivePeers").returnValue([peer, other]);
		const getBlocks = stub(communicator, "getBlocks").rejectedValue(new Error("requests already queued"));

		downloader.download(peer);
		await sleep(10);

		// Each of them once, then nobody is left to take the job and it is given up.
		getBlocks.calledTimes(2);
		assert.equal(getBlocks.getCallArgs(1)[0], other);
		assert.false(downloader.isDownloading());
	});

	it("#download - should leave a peer alone for a while after its download failed, then ask it again", async ({
		downloader,
	}) => {
		const fakeTimers = clock({ toFake: ["performance"] });
		const peer = makePeer(3);
		const getBlocks = stub(communicator, "getBlocks").rejectedValue(new Error("boom"));

		downloader.download(peer);
		await sleep(10);
		getBlocks.calledTimes(1);

		// A header of the peer itself does not bring it back early either.
		fakeTimers.tick(constants.FAILED_DOWNLOAD_COOLDOWN - 1);
		downloader.download(peer);
		await sleep(10);
		getBlocks.calledTimes(1);

		fakeTimers.tick(1);
		downloader.download(peer);
		await sleep(10);
		getBlocks.calledTimes(2);
	});

	it("#download - should truncate the queue when no peer can serve the replay", async ({ downloader }) => {
		stub(communicator, "getBlocks").rejectedValue(new Error("boom"));
		const banPeer = stub(peerDisposer, "banPeer");

		downloader.download(makePeer(3));
		await sleep(10);

		banPeer.calledOnce();
		assert.false(downloader.isDownloading());
	});

	it("#download - should ban a peer that returns fewer blocks than requested", async ({ downloader }) => {
		stub(communicator, "getBlocks").resolvedValue({ blocks: [makeBlock(1)] });
		const banPeer = stub(peerDisposer, "banPeer");

		downloader.download(makePeer(3));
		await sleep(10);

		banPeer.calledOnce();
		assert.false(downloader.isDownloading());
	});

	it("#download - should skip already applied blocks instead of banning the peer", async ({ downloader }) => {
		// Realistic signature check: a commit's proof signs over its predecessor's hash.
		const hasValidSignature = stub(commitProcessor, "hasValidSignature").callsFake(
			async (commit: any, previousBlockHash: string) => previousBlockHash === `hash${commit.block.number - 1}`,
		);
		const process = stub(commitProcessor, "process").resolvedValue(Enums.Consensus.ProcessorResult.Accepted);
		const banPeer = stub(peerDisposer, "banPeer");

		let resolveBlocks: any;
		stub(communicator, "getBlocks").returnValue(new Promise((resolve) => (resolveBlocks = resolve)));

		// Job for blocks 1-3 while our stored block is 0.
		downloader.download(makePeer(4));

		// Consensus commits blocks 1 and 2 via live gossip while the download is in flight.
		stub(stateStore, "getBlockNumber").returnValue(2);
		stub(stateStore, "getLastBlock").returnValue({ hash: "hash2" });

		resolveBlocks({ blocks: [makeBlock(1), makeBlock(2), makeBlock(3)] });
		await sleep(10);

		// Only block 3 is verified (against the store's block 2) and processed; no ban.
		banPeer.neverCalled();
		hasValidSignature.calledOnce();
		process.calledOnce();
		assert.false(downloader.isDownloading());
	});

	it("#download - should skip exactly the applied block when the store advanced by one", async ({ downloader }) => {
		const hasValidSignature = stub(commitProcessor, "hasValidSignature").callsFake(
			async (commit: any, previousBlockHash: string) => previousBlockHash === `hash${commit.block.number - 1}`,
		);
		const process = stub(commitProcessor, "process").resolvedValue(Enums.Consensus.ProcessorResult.Accepted);
		const banPeer = stub(peerDisposer, "banPeer");

		let resolveBlocks: any;
		stub(communicator, "getBlocks").returnValue(new Promise((resolve) => (resolveBlocks = resolve)));

		// Job for blocks 1-2 while our stored block is 0.
		downloader.download(makePeer(3));

		// The boundary case: exactly the first block of the job gets applied meanwhile.
		stub(stateStore, "getBlockNumber").returnValue(1);
		stub(stateStore, "getLastBlock").returnValue({ hash: "hash1" });

		resolveBlocks({ blocks: [makeBlock(1), makeBlock(2)] });
		await sleep(10);

		// Block 1 is dropped, block 2 is verified against block 1 and processed; no ban.
		banPeer.neverCalled();
		hasValidSignature.calledOnce();
		process.calledOnce();
		assert.false(downloader.isDownloading());
	});

	it("#download - should complete a job whose blocks were all applied meanwhile", async ({ downloader }) => {
		const hasValidSignature = stub(commitProcessor, "hasValidSignature").callsFake(
			async (commit: any, previousBlockHash: string) => previousBlockHash === `hash${commit.block.number - 1}`,
		);
		const process = stub(commitProcessor, "process");
		const banPeer = stub(peerDisposer, "banPeer");

		let resolveBlocks: any;
		stub(communicator, "getBlocks").returnValue(new Promise((resolve) => (resolveBlocks = resolve)));

		// Job for blocks 1-2 while our stored block is 0.
		downloader.download(makePeer(3));

		stub(stateStore, "getBlockNumber").returnValue(2);
		stub(stateStore, "getLastBlock").returnValue({ hash: "hash2" });

		resolveBlocks({ blocks: [makeBlock(1), makeBlock(2)] });
		await sleep(10);

		banPeer.neverCalled();
		hasValidSignature.neverCalled();
		process.neverCalled();
		assert.false(downloader.isDownloading());
	});

	it("#download - should not ban the peer when a block is applied while the batch deserialises", async ({
		downloader,
	}) => {
		const hasValidSignature = stub(commitProcessor, "hasValidSignature").callsFake(
			async (commit: any, previousBlockHash: string) => previousBlockHash === `hash${commit.block.number - 1}`,
		);
		let storedBlockNumber = 0;
		stub(stateStore, "getBlockNumber").callsFake(() => storedBlockNumber);
		stub(stateStore, "getLastBlock").callsFake(() => ({ hash: `hash${storedBlockNumber}` }));
		// Realistic processor: a commit that consensus already applied is skipped, not accepted.
		const process = stub(commitProcessor, "process").callsFake(async (commit: any) =>
			commit.block.number <= storedBlockNumber
				? Enums.Consensus.ProcessorResult.Skipped
				: Enums.Consensus.ProcessorResult.Accepted,
		);
		const banPeer = stub(peerDisposer, "banPeer");

		// Consensus commits block 1 inside the very await that deserialises the batch —
		// after the applied-blocks skip has already run.
		stub(commitFactory, "fromBytes").callsFake(async (buffer: Buffer) => {
			storedBlockNumber = 1;
			return { block: { hash: `hash${buffer[0]}`, number: buffer[0] } };
		});

		let resolveBlocks: any;
		stub(communicator, "getBlocks").returnValue(new Promise((resolve) => (resolveBlocks = resolve)));

		// Job for blocks 1-3 while our stored block is 0.
		downloader.download(makePeer(4));

		resolveBlocks({ blocks: [makeBlock(1), makeBlock(2), makeBlock(3)] });
		await sleep(10);

		// Every commit is verified against its true predecessor: block 1 against the hash
		// captured before the deserialise, later ones against the previous commit.
		banPeer.neverCalled();
		hasValidSignature.calledTimes(3);
		assert.equal(
			[0, 1, 2].map((n) => hasValidSignature.getCallArgs(n)[1]),
			["hash0", "hash1", "hash2"],
		);
		// Block 1 is skipped by the processor (already applied), 2 and 3 are accepted.
		process.calledTimes(3);
		assert.false(downloader.isDownloading());
	});

	it("#download - should cap the replay of the only queued job at the maximum batch size", async ({ downloader }) => {
		const rejecters: any[] = [];
		const getBlocks = stub(communicator, "getBlocks").callsFake(
			() => new Promise((_, reject) => rejecters.push(reject)),
		);
		const replayPeer = makePeer(100_000, "2.2.2.2");
		stub(repository, "getActivePeers").returnValue([replayPeer]);

		// Job for blocks 1-400 (a full batch) fails; the replacement range must be measured
		// from the job's start, not from the end of the failed job (which allowed 800).
		downloader.download(makePeer(500));
		rejecters[0](new Error("boom"));
		await sleep(10);

		getBlocks.calledTimes(2);
		getBlocks.calledWith(replayPeer, { fromBlockNumber: 1, limit: 400 });
	});

	it("#download - should accept a replay peer that can serve the shrunken range", async ({ downloader }) => {
		const rejecters: any[] = [];
		const getBlocks = stub(communicator, "getBlocks").callsFake(
			() => new Promise((_, reject) => rejecters.push(reject)),
		);

		// Job for blocks 1-400 fails after blocks up to 390 were applied meanwhile; a peer
		// holding blocks up to 394 (short of the original range's end) can serve the rest.
		downloader.download(makePeer(500));
		stub(stateStore, "getBlockNumber").returnValue(390);
		const replayPeer = makePeer(395, "3.3.3.3");
		stub(repository, "getActivePeers").returnValue([replayPeer]);

		rejecters[0](new Error("boom"));
		await sleep(10);

		getBlocks.calledTimes(2);
		getBlocks.calledWith(replayPeer, { fromBlockNumber: 391, limit: 4 });
		assert.true(downloader.isDownloading());
	});

	it("#download - should keep the exact range when replaying a job with successors", async ({ downloader }) => {
		const rejecters: any[] = [];
		const getBlocks = stub(communicator, "getBlocks").callsFake(
			() => new Promise((_, reject) => rejecters.push(reject)),
		);
		const replayPeer = makePeer(100_000, "2.2.2.2");
		stub(repository, "getActivePeers").returnValue([replayPeer]);

		// Jobs for blocks 1-400 and 401-800; the second fails and must be replayed unchanged
		// so the requested ranges stay contiguous.
		downloader.download(makePeer(500));
		downloader.download(makePeer(900));
		rejecters[1](new Error("boom"));
		await sleep(10);

		getBlocks.calledTimes(3);
		getBlocks.calledWith(replayPeer, { fromBlockNumber: 401, limit: 400 });
		assert.true(downloader.isDownloading());
	});

	it("#download - should replay a failed first job with a peer that has only the next blocks, and give up the jobs after it", async ({
		downloader,
	}) => {
		const requests: { resolve: any; reject: any }[] = [];
		const getBlocks = stub(communicator, "getBlocks").callsFake(
			() => new Promise((resolve, reject) => requests.push({ reject, resolve })),
		);
		const process = stub(commitProcessor, "process").resolvedValue(Enums.Consensus.ProcessorResult.Accepted);
		// Holds blocks 1-2: short of the first range, which only a peer making the same claim would have.
		const replayPeer = makePeer(3, "2.2.2.2");
		stub(repository, "getActivePeers").returnValue([replayPeer]);

		// Jobs for blocks 1-400 and 401-800; the first fails.
		downloader.download(makePeer(500));
		downloader.download(makePeer(900));
		requests[0].reject(new Error("boom"));
		await sleep(10);

		getBlocks.calledTimes(3);
		getBlocks.calledWith(replayPeer, { fromBlockNumber: 1, limit: 2 });

		// What the second job brings no longer follows on from the first and is not processed.
		requests[1].resolve({ blocks: [makeBlock(401 % 256)] });
		requests[2].resolve({ blocks: [makeBlock(1), makeBlock(2)] });
		await sleep(10);

		process.calledTimes(2);
		assert.false(downloader.isDownloading());
	});

	it("#download - should keep the range of a failed first job and the jobs after it when the new peer has all of it", async ({
		downloader,
	}) => {
		const requests: { resolve: any; reject: any }[] = [];
		const getBlocks = stub(communicator, "getBlocks").callsFake(
			() => new Promise((resolve, reject) => requests.push({ reject, resolve })),
		);
		const replayPeer = makePeer(100_000, "2.2.2.2");
		stub(repository, "getActivePeers").returnValue([replayPeer]);

		// Jobs for blocks 1-400 and 401-800; the first fails.
		downloader.download(makePeer(500));
		const successor = makePeer(900);
		downloader.download(successor);
		requests[0].reject(new Error("boom"));
		await sleep(10);

		getBlocks.calledTimes(3);
		getBlocks.calledWith(replayPeer, { fromBlockNumber: 1, limit: 400 });

		// The second job is still in the queue: its peer is not asked for another batch.
		successor.header = { blockNumber: 2000 };
		downloader.download(successor);
		getBlocks.calledTimes(3);
	});

	it("#download - should process a ready successor after a replayed job turns out to be fully applied", async ({
		downloader,
	}) => {
		// Blocks above 255 need two bytes.
		const makeWideBlock = (number: number): Buffer => {
			const buffer = Buffer.alloc(2);
			buffer.writeUInt16BE(number, 0);
			return buffer;
		};
		stub(commitFactory, "fromBytes").callsFake(async (buffer: Buffer) => {
			const number = buffer.readUInt16BE(0);
			return { block: { hash: `hash${number}`, number } };
		});
		// Blocks 401-402 form their own round, so the second job is processed as one slice.
		stub(roundCalculator, "calculateRound").callsFake((number: number) => ({
			maxValidators: 2,
			roundHeight: number <= 400 ? 1 : 401,
		}));
		let storedBlockNumber = 0;
		stub(stateStore, "getBlockNumber").callsFake(() => storedBlockNumber);
		// Live consensus applies blocks 1-400 while the first batch is being processed.
		const process = stub(commitProcessor, "process").callsFake(async () => {
			storedBlockNumber = 400;
			return Enums.Consensus.ProcessorResult.Accepted;
		});

		const requests: { resolve: any; reject: any }[] = [];
		stub(communicator, "getBlocks").callsFake(
			() => new Promise((resolve, reject) => requests.push({ reject, resolve })),
		);
		stub(repository, "getActivePeers").returnValue([makePeer(1000, "2.2.2.2")]);

		// Jobs for blocks 1-400 and 401-402. The second one arrives first and waits for the first.
		downloader.download(makePeer(401));
		downloader.download(makePeer(403));
		requests[1].resolve({ blocks: [makeWideBlock(401), makeWideBlock(402)] });
		await sleep(10);
		process.neverCalled();

		// The first peer serves only block 1, so the job is replayed after processing. By then consensus
		// is at 400: the replay has nothing left to fetch and must hand over to the successor that is
		// already ready instead of leaving it queued forever.
		requests[0].resolve({ blocks: [makeWideBlock(1)] });
		await sleep(10);

		process.calledTimes(3);
		assert.false(downloader.isDownloading());
	});

	it("#download - should not ban when the short reply was near the payload limit", async ({ downloader }) => {
		// 3 MiB of block data: another block could not fit the 3 MiB response limit, so the short reply
		// is legitimate.
		stub(communicator, "getBlocks").resolvedValue({ blocks: [makeBlock(1, 3_145_728)] });
		const banPeer = stub(peerDisposer, "banPeer");

		downloader.download(makePeer(3));
		await sleep(10);

		banPeer.neverCalled();
		assert.false(downloader.isDownloading());
	});

	// The most block data a short reply of `count` blocks to a request for `limit` blocks can hold while
	// the peer's budget still had room for one more block of the largest payload.
	const withheldUpTo = (limit: number, count: number): number =>
		getBlocksBudget(limit) - maxPayload - (count + 1) * constants.COMMIT_BUDGET_OVERHEAD;

	it("#download - should ban when the peer's budget had room for the next block", async ({ downloader }) => {
		// Blocks 1-4 requested, 1-3 returned.
		const blocks = [makeBlock(1), makeBlock(2), makeBlock(3, withheldUpTo(4, 3) - 2)];
		stub(communicator, "getBlocks").resolvedValue({ blocks });
		const banPeer = stub(peerDisposer, "banPeer");

		downloader.download(makePeer(5));
		await sleep(10);

		banPeer.calledOnce();
	});

	it("#download - should not ban when the peer's budget may have had no room for the next block", async ({
		downloader,
	}) => {
		// One byte more than above. The reply is far below the response limit less one block, but the
		// peer charges a fixed overhead per block on top of the payload and reserves the framing, so a
		// full next block may not have fit.
		const blocks = [makeBlock(1), makeBlock(2), makeBlock(3, withheldUpTo(4, 3) - 1)];
		stub(communicator, "getBlocks").resolvedValue({ blocks });
		const banPeer = stub(peerDisposer, "banPeer");

		downloader.download(makePeer(5));
		await sleep(10);

		banPeer.neverCalled();
	});
});
