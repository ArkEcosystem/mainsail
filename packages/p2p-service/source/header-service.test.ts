import { Events, Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { constants } from "./constants.js";
import { HeaderService } from "./header-service.js";

const header = (blockNumber: number): any => ({ blockNumber, round: 0, step: 0 });

describe<{
	headerService: HeaderService;
	repository: any;
	blockDownloader: any;
	proposalDownloader: any;
	messageDownloader: any;
	logger: any;
	peer: any;
	dispatched: any[][];
}>("HeaderService", ({ it, assert, beforeEach, afterEach, spy }) => {
	// `sleep` holds the real setTimeout, which fake timers do not reach; the delay is shortened instead.
	const delay = constants.CHECK_HEADER_DELAY;
	const elapse = async (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

	afterEach(() => {
		constants.CHECK_HEADER_DELAY = delay;
	});

	beforeEach((context) => {
		constants.CHECK_HEADER_DELAY = 1;

		// An active peer: its verification brought the header it has.
		context.peer = {
			header: header(6),
			ip: "1.1.1.1",
			toData() {
				return { header: { ...this.header }, ip: this.ip };
			},
		};
		context.dispatched = [];
		context.repository = { getActivePeer: () => context.peer, hasActivePeer: () => true };
		context.blockDownloader = { download: () => {} };
		context.proposalDownloader = { download: () => {} };
		context.messageDownloader = { download: () => {} };
		context.logger = { debug: () => {} };

		const app = new Application();
		app.bind(Identifiers.Services.EventDispatcher.Service).toConstantValue({
			dispatch: async (...parameters: any[]) => void context.dispatched.push(parameters),
		});
		app.bind(Identifiers.P2P.Peer.Repository).toConstantValue(context.repository);
		app.bind(Identifiers.P2P.Downloader.Block).toConstantValue(context.blockDownloader);
		app.bind(Identifiers.P2P.Downloader.Proposal).toConstantValue(context.proposalDownloader);
		app.bind(Identifiers.P2P.Downloader.Message).toConstantValue(context.messageDownloader);
		app.bind(Identifiers.P2P.Logger).toConstantValue(context.logger);

		context.headerService = app.resolve(HeaderService);
	});

	it("should record the header at once and start the downloads after the delay", async ({
		headerService,
		peer,
		blockDownloader,
		proposalDownloader,
		messageDownloader,
	}) => {
		const downloads = [blockDownloader, proposalDownloader, messageDownloader].map((downloader) =>
			spy(downloader, "download"),
		);

		headerService.handle(peer, header(7));

		assert.equal(peer.header, header(7));
		for (const download of downloads) {
			download.neverCalled();
		}

		await elapse();

		for (const download of downloads) {
			download.calledOnce();
			download.calledWith(peer);
		}
	});

	it("should run one check per peer at a time, on the latest header", async ({
		headerService,
		peer,
		blockDownloader,
	}) => {
		const download = spy(blockDownloader, "download");

		headerService.handle(peer, header(7));
		headerService.handle(peer, header(8));
		await elapse();

		download.calledOnce();
		assert.equal(peer.header, header(8));

		headerService.handle(peer, header(9));
		await elapse();

		download.calledTimes(2);
	});

	it("should not start downloads for a peer that is no longer active", async ({
		headerService,
		peer,
		repository,
		blockDownloader,
	}) => {
		const download = spy(blockDownloader, "download");
		repository.hasActivePeer = () => false;

		headerService.handle(peer, header(7));
		await elapse();

		download.neverCalled();
	});

	it("should not start downloads for a peer whose address is another peer's by now", async ({
		headerService,
		peer,
		repository,
		blockDownloader,
		proposalDownloader,
		messageDownloader,
	}) => {
		const downloads = [blockDownloader, proposalDownloader, messageDownloader].map((downloader) =>
			spy(downloader, "download"),
		);
		headerService.handle(peer, header(7));

		// The connection dropped and the address came back within the delay: it is active, as another peer.
		repository.getActivePeer = () => ({ ...peer });
		await elapse();

		for (const download of downloads) {
			download.neverCalled();
		}
	});

	it("should log a download that fails to start instead of leaving the rejection unhandled", async ({
		headerService,
		peer,
		blockDownloader,
		logger,
	}) => {
		blockDownloader.download = () => {
			throw new Error("boom");
		};
		const debug = spy(logger, "debug");

		headerService.handle(peer, header(7));
		await elapse();

		debug.calledWith("Checking the header of 1.1.1.1 failed: boom", "p2p");
	});

	it("should announce a new block number of an active peer, with the peer's data as it is then", ({
		headerService,
		peer,
		dispatched,
	}) => {
		headerService.handle(peer, header(7));

		assert.equal(dispatched, [[Events.PeerEvent.Updated, { header: header(7), ip: "1.1.1.1" }]]);
	});

	it("should not announce a header that brings no new block number", ({ headerService, peer, dispatched }) => {
		headerService.handle(peer, { ...header(6), round: 1 });

		assert.equal(peer.header.round, 1);
		assert.equal(dispatched, []);
	});

	it("should not announce a peer that is not active, whatever its header says", ({
		headerService,
		peer,
		repository,
		dispatched,
	}) => {
		repository.hasActivePeer = () => false;

		// A known peer that is verified again: it had a header from the time it was active.
		headerService.handle(peer, header(7));
		assert.equal(peer.header, header(7));

		// An address verified for the first time has none; reading it would throw.
		const fresh: any = {
			get header() {
				throw new Error("no header yet");
			},
			set header(value: unknown) {
				Object.defineProperty(this, "header", { value, writable: true });
			},
			ip: "2.2.2.2",
		};
		headerService.handle(fresh, header(7));
		assert.equal(fresh.header, header(7));

		assert.equal(dispatched, []);
	});
});
