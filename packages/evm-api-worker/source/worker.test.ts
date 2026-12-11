import { Events, Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";

import { describe } from "@mainsail/test-runner";
import { Worker } from "./worker";

const makeIpc = () => {
	const ipc = {
		dispose: async () => 0,
		drain: async () => {},
		getQueueSize: () => 3,
		isStopped: () => false,
		kill: async () => 7,
		registerEventHandler: (..._: unknown[]) => {},
		requests: [] as unknown[][],
		respond: async (..._: unknown[]): Promise<unknown> => undefined,
		sendRequest: async (...arguments_: unknown[]): Promise<unknown> => {
			ipc.requests.push(arguments_);

			return ipc.respond(...arguments_);
		},
	};

	return ipc;
};

const makeUnit = (blockNumber: number) => ({ blockNumber }) as any;

const deferred = () => {
	let resolve!: (value?: unknown) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise((res, rej) => {
		resolve = res;
		reject = rej;
	});

	return { promise, reject, resolve };
};

const within = async <T>(promise: Promise<T>): Promise<T> =>
	Promise.race([
		promise,
		new Promise<T>((_, reject) => setTimeout(() => reject(new Error("Request did not settle in time")), 500)),
	]);

const waitFor = async (condition: () => boolean) => {
	const startedAt = Date.now();

	while (!condition()) {
		if (Date.now() - startedAt > 1000) {
			throw new Error("Condition not met in time");
		}

		await new Promise((resolve) => setImmediate(resolve));
	}
};

describe<{
	app: Application;
	worker: Worker;
	ipc: ReturnType<typeof makeIpc>;
	subprocesses: ReturnType<typeof makeIpc>[];
	spawned: number;
	logs: string[][];
	terminations: unknown[][];
	eventDispatcher: any;
	p2pRepository: any;
}>("Worker", ({ assert, beforeEach, it, spy, stub }) => {
	beforeEach((context) => {
		context.ipc = makeIpc();
		context.subprocesses = [context.ipc];
		context.spawned = 0;
		context.logs = [];
		context.terminations = [];
		context.eventDispatcher = { listen: () => {} };
		context.p2pRepository = { getActivePeers: () => [] };

		context.app = new Application();
		// The injected factory hands back our fake subprocess instead of spawning a thread.
		context.app.bind(Identifiers.Evm.WorkerSubprocess.Factory).toConstantValue(() => {
			context.spawned++;

			return context.subprocesses.shift() ?? makeIpc();
		});
		context.app.bind(Identifiers.Services.EventDispatcher.Service).toConstantValue(context.eventDispatcher);
		context.app.bind(Identifiers.P2P.Peer.Repository).toConstantValue(context.p2pRepository);

		const log = (level: string) => (message: string) => context.logs.push([level, message]);
		context.app
			.bind(Identifiers.Services.Log.Service)
			.toConstantValue({ error: log("error"), info: log("info"), warn: log("warn") });
		stub(context.app, "terminate").callsFake(async (...arguments_) => void context.terminations.push(arguments_));

		context.worker = context.app.resolve(Worker);
	});

	const startWorker = async (worker: Worker, flags = { thread: "evm-api" } as any) => {
		await worker.boot(flags);
		await worker.start(10);
	};

	const stopIpc = (ipc: ReturnType<typeof makeIpc>) => {
		ipc.isStopped = () => true;
		ipc.respond = async () => {
			throw new Error("Worker stopped with exit code 1");
		};
	};

	const respawned = (logs: string[][], times = 1) =>
		logs.filter(([level, message]) => level === "info" && message === "Respawned the evm-api worker").length ===
		times;

	const addReplacement = (subprocesses: ReturnType<typeof makeIpc>[]) => {
		const replacement = makeIpc();
		subprocesses.push(replacement);

		return replacement;
	};

	it("initialize subscribes to the peer added and removed events", ({ app, eventDispatcher }) => {
		// initialize() ran during resolve() in beforeEach; assert its side effects on a fresh resolve.
		const listen = spy(eventDispatcher, "listen");
		const fresh = app.resolve(Worker);

		listen.calledTimes(2);
		listen.calledNthWith(0, Events.PeerEvent.Added, fresh);
		listen.calledNthWith(1, Events.PeerEvent.Removed, fresh);
	});

	it("boot sends a single boot request and memoizes it", async ({ worker, ipc }) => {
		const sendRequest = spy(ipc, "sendRequest");
		const flags = { thread: "evm-api" } as any;

		await worker.boot(flags);
		await worker.boot(flags);

		sendRequest.calledOnce();
		sendRequest.calledWith("boot", flags);
	});

	it("dispose drains, requests an inner dispose, then terminates the subprocess", async ({ worker, ipc }) => {
		const drain = spy(ipc, "drain");
		const sendRequest = spy(ipc, "sendRequest");
		const dispose = spy(ipc, "dispose");

		await worker.dispose();

		drain.calledOnce();
		sendRequest.calledWith("dispose");
		dispose.calledOnce();
	});

	it("dispose still terminates the subprocess when the inner dispose request fails", async ({ worker, ipc }) => {
		ipc.sendRequest = async () => {
			throw new Error("worker already gone");
		};
		const dispose = spy(ipc, "dispose");

		await assert.resolves(() => worker.dispose());

		dispose.calledOnce();
	});

	it("dispose is memoized across calls", async ({ worker, ipc }) => {
		const drain = spy(ipc, "drain");

		await worker.dispose();
		await worker.dispose();

		drain.calledOnce();
	});

	it("kill terminates the subprocess and returns its exit code", async ({ worker, ipc }) => {
		const kill = spy(ipc, "kill");

		assert.equal(await worker.kill(), 7);
		kill.calledOnce();
	});

	it("getQueueSize reports the subprocess queue size", ({ worker }) => {
		assert.equal(worker.getQueueSize(), 3);
	});

	it("registerEventHandler forwards to the subprocess", ({ worker, ipc }) => {
		const register = spy(ipc, "registerEventHandler");
		const callback = () => {};

		worker.registerEventHandler("some-event", callback);

		register.calledWith("some-event", callback);
	});

	it("start requests start with the block number", async ({ worker, ipc }) => {
		const sendRequest = spy(ipc, "sendRequest");

		await worker.boot({});
		await worker.start(42);

		sendRequest.calledWith("start", 42);
	});

	it("onCommit requests commit with the unit block number", async ({ worker, ipc }) => {
		const sendRequest = spy(ipc, "sendRequest");

		await worker.boot({});
		await worker.onCommit({ blockNumber: 99 } as any);

		sendRequest.calledWith("commit", 99);
	});

	it("setPeerCount requests setPeerCount with the count", async ({ worker, ipc }) => {
		const sendRequest = spy(ipc, "sendRequest");

		await worker.boot({});
		await worker.setPeerCount(5);

		sendRequest.calledWith("setPeerCount", 5);
	});

	it("handle relays the current peer count to the subprocess", async ({ worker, ipc, p2pRepository }) => {
		p2pRepository.getActivePeers = () => [{}, {}, {}];
		const sendRequest = spy(ipc, "sendRequest");

		await worker.boot({});
		await worker.handle({ data: {}, name: "peer.added" });

		sendRequest.calledWith("setPeerCount", 3);
	});

	it("onCommit returns before the worker finishes the commit", async ({ worker, ipc }) => {
		await startWorker(worker);
		const commit = deferred();
		ipc.respond = async (method) => (method === "commit" ? commit.promise : undefined);

		await within(worker.onCommit(makeUnit(11)));
		await waitFor(() => ipc.requests.length === 3);

		assert.equal(ipc.requests[2], ["commit", 11]);
		commit.resolve();
	});

	it("onCommit logs when a running worker rejects the commit", async (context) => {
		const { worker, ipc, logs } = context;
		await startWorker(worker);
		ipc.respond = async () => {
			throw new Error("commit failed");
		};

		await assert.resolves(() => worker.onCommit(makeUnit(11)));
		await waitFor(() => logs.length > 0);

		assert.equal(logs.at(-1), ["error", "evm-api worker failed to commit: commit failed"]);
		assert.equal(context.spawned, 1);
	});

	it("handle logs when a running worker rejects the peer count", async (context) => {
		const { worker, ipc, logs } = context;
		await startWorker(worker);
		ipc.respond = async () => {
			throw new Error("peer count rejected");
		};

		await assert.resolves(() => worker.handle({ data: {}, name: "peer.added" }));

		assert.equal(logs.at(-1), ["error", "evm-api worker failed to setPeerCount: peer count rejected"]);
		assert.equal(context.spawned, 1);
	});

	it("onCommit respawns a stopped worker at the committed block and restores handlers and the peer count", async ({
		worker,
		ipc,
		subprocesses,
		logs,
	}) => {
		const flags = { thread: "evm-api" } as any;
		const callback = () => {};
		worker.registerEventHandler("some-event", callback);
		await startWorker(worker, flags);

		const replacement = addReplacement(subprocesses);
		const register = spy(replacement, "registerEventHandler");
		const kill = spy(ipc, "kill");
		stopIpc(ipc);

		await worker.onCommit(makeUnit(11));
		await waitFor(() => respawned(logs));

		kill.calledOnce();
		register.calledWith("some-event", callback);
		assert.equal(replacement.requests, [
			["boot", flags],
			["start", 11],
			["setPeerCount", 0],
		]);
		assert.equal(ipc.requests, [
			["boot", flags],
			["start", 10],
		]);
		assert.true(logs.some(([level, message]) => level === "warn" && message === "Respawning the evm-api worker"));
	});

	it("onCommit respawns when the worker dies during the commit", async ({ worker, ipc, subprocesses, logs }) => {
		await startWorker(worker);

		const replacement = addReplacement(subprocesses);
		ipc.respond = async (method) => {
			if (method === "commit") {
				stopIpc(ipc);
				throw new Error("Worker stopped with exit code 1");
			}
		};

		await assert.resolves(() => worker.onCommit(makeUnit(11)));
		await waitFor(() => respawned(logs));

		assert.equal(replacement.requests[1], ["start", 11]);
		assert.false(logs.some(([level]) => level === "error"));
	});

	it("starts the respawn from any request that finds the worker stopped", async (context) => {
		const { worker, ipc, subprocesses, logs } = context;
		await startWorker(worker);

		const replacement = addReplacement(subprocesses);
		stopIpc(ipc);

		await worker.setPeerCount(5);
		await waitFor(() => respawned(logs));

		assert.equal(context.spawned, 2);
		assert.equal(replacement.requests[1], ["start", 10]);
	});

	it("skips every request while the worker respawns and restarts it at the latest block", async (context) => {
		const { worker, ipc, subprocesses, logs } = context;
		await startWorker(worker);

		const boot = deferred();
		const replacement = addReplacement(subprocesses);
		replacement.respond = async (method) => (method === "boot" ? boot.promise : undefined);
		stopIpc(ipc);

		await worker.onCommit(makeUnit(11));
		await waitFor(() => replacement.requests.length === 1);

		await within(worker.setPeerCount(5));
		await within(worker.handle({ data: {}, name: "peer.added" }));
		await within(worker.onCommit(makeUnit(12)));

		assert.length(replacement.requests, 1);

		boot.resolve();
		await waitFor(() => respawned(logs));

		assert.equal(replacement.requests[1], ["start", 12]);
		assert.equal(context.spawned, 2);
	});

	it("forwards commits and the peer count while the respawned worker starts", async ({
		worker,
		ipc,
		subprocesses,
		logs,
	}) => {
		await startWorker(worker);

		const start = deferred();
		const replacement = addReplacement(subprocesses);
		replacement.respond = async (method) => (method === "start" ? start.promise : undefined);
		stopIpc(ipc);

		await worker.onCommit(makeUnit(11));
		await waitFor(() => replacement.requests.length === 3);

		assert.equal(replacement.requests[2], ["setPeerCount", 0]);

		await worker.onCommit(makeUnit(12));
		await waitFor(() => replacement.requests.length === 4);

		assert.equal(replacement.requests[3], ["commit", 12]);
		assert.false(respawned(logs));

		start.resolve();
		await waitFor(() => respawned(logs));
	});

	it("respawns the worker again when the replacement dies", async (context) => {
		const { worker, ipc, subprocesses, logs } = context;
		await startWorker(worker);

		const replacement = addReplacement(subprocesses);
		addReplacement(subprocesses);
		stopIpc(ipc);

		await worker.onCommit(makeUnit(11));
		await waitFor(() => respawned(logs));

		stopIpc(replacement);
		await worker.onCommit(makeUnit(12));
		await waitFor(() => respawned(logs, 2));

		assert.equal(context.spawned, 3);
	});

	for (const failing of ["boot", "start"]) {
		it(`terminates the node when the respawned worker fails to ${failing}`, async (context) => {
			const { worker, ipc, subprocesses, terminations } = context;
			await startWorker(worker);

			const error = new Error(`${failing} failed`);
			const replacement = addReplacement(subprocesses);
			replacement.respond = async (method) => {
				if (method === failing) {
					throw error;
				}
			};
			stopIpc(ipc);

			await worker.onCommit(makeUnit(11));
			await waitFor(() => terminations.length === 1);

			assert.equal(terminations[0], ["evm-api worker failed to respawn", error]);
			assert.false(respawned(context.logs));

			stopIpc(replacement);
			await assert.resolves(() => worker.setPeerCount(5));
			await assert.resolves(() => worker.onCommit(makeUnit(12)));
			await new Promise((resolve) => setTimeout(resolve, 10));

			assert.equal(context.spawned, 2);
			assert.length(terminations, 1);
		});
	}

	it("drops requests after the respawned worker fails to boot", async ({
		worker,
		ipc,
		subprocesses,
		terminations,
	}) => {
		await startWorker(worker);

		const replacement = addReplacement(subprocesses);
		replacement.respond = async (method) => {
			if (method === "boot") {
				throw new Error("boot failed");
			}
		};
		stopIpc(ipc);

		await worker.onCommit(makeUnit(11));
		await waitFor(() => terminations.length === 1);

		await assert.resolves(() => worker.setPeerCount(5));
		await assert.resolves(() => worker.onCommit(makeUnit(12)));
		await new Promise((resolve) => setTimeout(resolve, 10));

		assert.equal(
			replacement.requests.map(([method]) => method),
			["boot"],
		);
	});

	it("terminates the node instead of respawning again when the replacement dies while it starts", async (context) => {
		const { worker, ipc, subprocesses, terminations } = context;
		await startWorker(worker);

		const start = deferred();
		const replacement = addReplacement(subprocesses);
		replacement.respond = async (method) => (method === "start" ? start.promise : undefined);
		stopIpc(ipc);

		await worker.onCommit(makeUnit(11));
		await waitFor(() => replacement.requests.length === 3);

		stopIpc(replacement);
		await worker.onCommit(makeUnit(12));
		await new Promise((resolve) => setTimeout(resolve, 10));

		assert.equal(context.spawned, 2);

		start.reject(new Error("Worker stopped with exit code 1"));
		await waitFor(() => terminations.length === 1);

		assert.equal(context.spawned, 2);
	});

	it("does not terminate the node when a respawn fails during shutdown", async ({
		worker,
		ipc,
		subprocesses,
		terminations,
	}) => {
		await startWorker(worker);

		const boot = deferred();
		const replacement = addReplacement(subprocesses);
		replacement.respond = async (method) => (method === "boot" ? boot.promise : undefined);
		stopIpc(ipc);

		await worker.onCommit(makeUnit(11));
		await waitFor(() => replacement.requests.length === 1);
		const disposed = worker.dispose();
		boot.reject(new Error("Worker is being disposed"));
		await disposed;
		await new Promise((resolve) => setTimeout(resolve, 10));

		assert.length(terminations, 0);
	});

	it("creates no replacement when the worker is disposed while the respawn kills it", async (context) => {
		const { worker, ipc } = context;
		await startWorker(worker);

		const kill = deferred();
		ipc.kill = async () => {
			await kill.promise;

			return 0;
		};
		stopIpc(ipc);

		await worker.onCommit(makeUnit(11));
		const disposed = worker.dispose();
		kill.resolve();
		await within(disposed);

		assert.equal(context.spawned, 1);
	});

	it("disposes the replacement without starting it when the worker is disposed while the respawn boots it", async ({
		worker,
		ipc,
		subprocesses,
	}) => {
		await startWorker(worker);

		const boot = deferred();
		const replacement = addReplacement(subprocesses);
		replacement.respond = async (method) => (method === "boot" ? boot.promise : undefined);
		const dispose = spy(replacement, "dispose");
		stopIpc(ipc);

		await worker.onCommit(makeUnit(11));
		await waitFor(() => replacement.requests.length === 1);
		const disposed = worker.dispose();
		await new Promise((resolve) => setImmediate(resolve));

		dispose.neverCalled();

		boot.resolve();
		await within(disposed);

		assert.equal(
			replacement.requests.map(([method]) => method),
			["boot", "dispose"],
		);
		dispose.calledOnce();
	});

	it("disposes the worker when a failed respawn terminates the node", async ({ app, worker, ipc, subprocesses }) => {
		await startWorker(worker);

		const replacement = addReplacement(subprocesses);
		replacement.respond = async (method) => {
			if (method === "start") {
				throw new Error("start failed");
			}
		};
		const dispose = spy(replacement, "dispose");
		let disposed: Promise<void> | undefined;
		app.terminate = async () => {
			disposed = worker.dispose();
			await disposed;

			return new Promise<never>(() => {});
		};
		stopIpc(ipc);

		await worker.onCommit(makeUnit(11));
		await waitFor(() => disposed !== undefined);
		await within(disposed!);

		dispose.calledOnce();
	});

	for (const [label, prepare] of [
		["before it started", async (worker: Worker) => worker.boot({})],
		["while it is disposed", async (worker: Worker) => startWorker(worker).then(() => worker.dispose())],
		[
			"after it was killed",
			async (worker: Worker) => startWorker(worker).then(async () => void (await worker.kill())),
		],
	] as const) {
		it(`drops requests without respawning the worker ${label}`, async (context) => {
			const { worker, ipc } = context;

			await prepare(worker);
			stopIpc(ipc);

			await assert.resolves(() => worker.onCommit(makeUnit(11)));
			await assert.resolves(() => worker.setPeerCount(5));
			await new Promise((resolve) => setTimeout(resolve, 10));

			assert.equal(context.spawned, 1);
			assert.length(context.logs, 0);
		});
	}
});
