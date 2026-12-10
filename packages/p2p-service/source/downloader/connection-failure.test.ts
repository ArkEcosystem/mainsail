import { Enums, Identifiers } from "@mainsail/constants";
import { ConnectionError } from "@mainsail/exceptions";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { downloadCooldown } from "../../test/helpers/peer.js";
import { PeerDisposer } from "../peer-disposer.js";
import { PeerRepository } from "../peer-repository.js";
import { MessageDownloader } from "./message-downloader.js";

// The downloader, the disposer and the repository as they run in a node. A request to a peer has failed
// with its connection: the transport is closing it, and until the close arrives every further request to
// the peer fails at once. A downloader that kept turning to this peer would never yield to the event
// loop, so the close could never arrive and the node would hang.
describe<{
	downloader: MessageDownloader;
	repository: PeerRepository;
	communicator: { calls: number; reason: Enums.P2P.CloseReason; getMessages: () => Promise<unknown> };
	peer: any;
}>("Downloading from a peer whose connection failed", ({ it, assert, beforeEach }) => {
	// Far more attempts than any test needs; past it the request just stays open, so that a downloader
	// that spins fails the assertions instead of hanging the test run.
	const ATTEMPTS_BEFORE_GIVING_IN = 1000;

	beforeEach((context) => {
		context.peer = {
			...downloadCooldown,
			header: {
				blockNumber: 2,
				round: 0,
				validatorsSignedPrecommit: [true, true],
				validatorsSignedPrevote: [true, true],
			},
			ip: "1.2.3.4",
			toData: () => ({ ip: "1.2.3.4" }),
		};
		context.communicator = {
			calls: 0,
			getMessages: async () => {
				if (++context.communicator.calls >= ATTEMPTS_BEFORE_GIVING_IN) {
					return new Promise(() => {});
				}

				throw new ConnectionError(context.communicator.reason, "No request to 1.2.3.4 went out");
			},
			reason: Enums.P2P.CloseReason.NotOpen,
		};

		const app = new Application();
		app.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue({ getRequired: () => 3 })
			.whenTagged("plugin", "p2p-service");
		app.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue({ getRequired: () => 4002 })
			.whenTagged("plugin", "p2p-websocket");
		app.bind(Identifiers.Services.EventDispatcher.Service).toConstantValue({
			dispatch: async () => {},
			listen: () => {},
		});
		app.bind(Identifiers.Services.Log.Service).toConstantValue({ debug: () => {} });
		app.bind(Identifiers.P2P.WebSocket.Service).toConstantValue({ isBanned: () => false });
		app.bind(Identifiers.P2P.Peer.Repository).to(PeerRepository).inSingletonScope();
		app.bind(Identifiers.P2P.Peer.Disposer).to(PeerDisposer).inSingletonScope();
		app.bind(Identifiers.P2P.Peer.Communicator).toConstantValue(context.communicator);
		app.bind(Identifiers.P2P.Header.Factory).toConstantValue(() => ({
			blockNumber: 2,
			round: 0,
			validatorsSignedPrecommit: [false, false],
			validatorsSignedPrevote: [false, false],
		}));
		app.bind(Identifiers.P2P.Downloader.Block).toConstantValue({ isDownloading: () => false });
		app.bind(Identifiers.Cryptography.Message.Factory).toConstantValue({ makeMessageFromBytes: async () => ({}) });
		app.bind(Identifiers.Consensus.Processor.Message).toConstantValue({
			process: async () => Enums.Consensus.ProcessorResult.Accepted,
		});
		app.bind(Identifiers.Cryptography.Configuration).toConstantValue({
			getMilestone: () => ({ roundValidators: 2 }),
		});
		app.bind(Identifiers.State.Store).toConstantValue({ getBlockNumber: () => 2 });

		context.repository = app.get(Identifiers.P2P.Peer.Repository);
		context.repository.setActivePeer(context.peer);
		context.downloader = app.resolve(MessageDownloader);
	});

	it("should ask the peer once, take it off the active list and leave the event loop running", async ({
		downloader,
		repository,
		communicator,
		peer,
	}) => {
		let timerFired = false;
		const timer = new Promise<void>((resolve) =>
			setTimeout(() => {
				timerFired = true;
				resolve();
			}, 0),
		);

		downloader.download(peer);

		// Promise turns only: what a spinning downloader would leave no way out of.
		for (
			let turn = 0;
			turn < 10 * ATTEMPTS_BEFORE_GIVING_IN && communicator.calls < ATTEMPTS_BEFORE_GIVING_IN;
			turn++
		) {
			await Promise.resolve();
		}

		assert.equal(communicator.calls, 1);
		assert.false(repository.hasActivePeer(peer.ip));
		// Still known, so the service loop dials it again.
		assert.equal(repository.getKnownPeers(), [peer]);
		assert.false(downloader.isDownloading());

		await timer;
		assert.true(timerFired);
	});

	it("should ask the peer once and keep it active when our own queue had no room for the request", async ({
		downloader,
		repository,
		communicator,
		peer,
	}) => {
		communicator.reason = Enums.P2P.CloseReason.RequestQueueFull;

		downloader.download(peer);

		for (
			let turn = 0;
			turn < 10 * ATTEMPTS_BEFORE_GIVING_IN && communicator.calls < ATTEMPTS_BEFORE_GIVING_IN;
			turn++
		) {
			await Promise.resolve();
		}

		// The peer did nothing wrong and stays; the short pause is all that keeps the retry from it.
		assert.equal(communicator.calls, 1);
		assert.true(repository.hasActivePeer(peer.ip));
		assert.true(peer.hasFailedDownloadRecently());
		assert.false(downloader.isDownloading());
	});
});
