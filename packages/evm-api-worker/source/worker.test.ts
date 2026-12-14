import { Events, Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";

import { describe } from "@mainsail/test-runner";
import { Worker } from "./worker";

const makeIpc = () => {
	const pending = new Set<(error: Error) => void>();

	const ipc = {
		dispose: async () => {
			ipc.exit(new Error("Worker is being disposed"));

			return 0;
		},
		drain: async () => {},
		exit: (error?: Error) => {
			ipc.stop(error);

			for (const listener of ipc.exitListeners) {
				listener();
			}
		},
		exitListeners: [] as (() => void)[],
		getQueueSize: () => 3,
		isStopped: () => ipc.stopped,
		kill: async () => {
			ipc.exit(new Error("Worker was killed"));

			return 7;
		},
		onExit: (listener: () => void) => void ipc.exitListeners.push(listener),
		requests: [] as unknown[][],
		respond: async (..._: unknown[]): Promise<unknown> => undefined,
		sendRequest: async (...arguments_: unknown[]): Promise<unknown> => {
			if (ipc.stopped) {
				throw new Error("Worker stopped with exit code 1");
			}

			ipc.requests.push(arguments_);

			return new Promise((resolve, reject) => {
				pending.add(reject);
				ipc.respond(...arguments_)
					.then(resolve, reject)
					.finally(() => pending.delete(reject));
			});
		},
		stop: (error = new Error("Worker stopped with exit code 1")) => {
			ipc.stopped = true;

			for (const reject of pending) {
				reject(error);
			}

			pending.clear();
		},
		stopped: false,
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

const settle = async () => new Promise((resolve) => setTimeout(resolve, 10));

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
}>("Worker", ({ assert, beforeEach, clock, it, spy, stub }) => {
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

	it("start requests start with the block number", async ({ worker, ipc }) => {
		const sendRequest = spy(ipc, "sendRequest");

		await worker.boot({});
		await worker.start(42);

		sendRequest.calledWith("start", 42);
	});

	it("onCommit requests commit with the unit block number", async ({ worker, ipc }) => {
		const sendRequest = spy(ipc, "sendRequest");

		await worker.boot({});
		await worker.onCommit(makeUnit(99));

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

		assert.equal(logs, [["error", "evm-api worker failed to commit: commit failed"]]);
		assert.equal(context.spawned, 1);
	});

	it("handle logs when a running worker rejects the peer count", async (context) => {
		const { worker, ipc, logs } = context;
		await startWorker(worker);
		ipc.respond = async () => {
			throw new Error("peer count rejected");
		};

		await assert.resolves(() => worker.handle({ data: {}, name: "peer.added" }));

		assert.equal(logs, [["error", "evm-api worker failed to setPeerCount: peer count rejected"]]);
		assert.equal(context.spawned, 1);
	});

	it("onCommit respawns a stopped worker at the committed block and restores the peer count", async ({
		worker,
		ipc,
		subprocesses,
		logs,
		p2pRepository,
	}) => {
		const flags = { thread: "evm-api" } as any;
		await startWorker(worker, flags);

		const replacement = addReplacement(subprocesses);
		const kill = spy(ipc, "kill");
		p2pRepository.getActivePeers = () => [{}, {}];
		ipc.stop();

		await worker.onCommit(makeUnit(11));
		await waitFor(() => respawned(logs));

		kill.calledOnce();
		assert.equal(replacement.requests, [
			["boot", flags],
			["start", 11],
			["setPeerCount", 2],
		]);
		assert.equal(ipc.requests, [
			["boot", flags],
			["start", 10],
		]);
		assert.equal(logs, [
			["warn", "Respawning the evm-api worker"],
			["info", "Respawned the evm-api worker"],
		]);
	});

	it("onCommit respawns when the worker dies during the commit", async ({ worker, ipc, subprocesses, logs }) => {
		await startWorker(worker);

		const replacement = addReplacement(subprocesses);
		ipc.respond = async (method) => {
			if (method === "commit") {
				ipc.stop();
			}
		};

		await assert.resolves(() => worker.onCommit(makeUnit(11)));
		await waitFor(() => respawned(logs));

		assert.equal(replacement.requests[1], ["start", 11]);
		assert.false(logs.some(([level]) => level === "error"));
	});

	it("respawns the worker as soon as it exits", async ({ worker, ipc, subprocesses, logs }) => {
		await startWorker(worker);

		const replacement = addReplacement(subprocesses);
		ipc.exit();

		await waitFor(() => respawned(logs));

		assert.equal(
			replacement.requests.map(([method]) => method),
			["boot", "start", "setPeerCount"],
		);
		assert.equal(replacement.requests[1], ["start", 10]);
	});

	it("ignores the exit of a worker it already replaced", async (context) => {
		const { worker, ipc, subprocesses, logs } = context;
		await startWorker(worker);

		const replacement = addReplacement(subprocesses);
		ipc.exit();
		await waitFor(() => respawned(logs));

		ipc.exit();
		await settle();

		assert.equal(context.spawned, 2);
		assert.true(respawned(logs));
		assert.false(replacement.isStopped());
	});

	it("respawns the worker when a commit does not finish in time", async ({ worker, ipc, subprocesses, logs }) => {
		await startWorker(worker);
		const fake = clock({ toFake: ["setTimeout", "clearTimeout"] });
		ipc.respond = async (method) => (method === "commit" ? new Promise(() => {}) : undefined);
		const replacement = addReplacement(subprocesses);

		await within(worker.onCommit(makeUnit(11)));
		await fake.tickAsync(29_999);

		assert.length(replacement.requests, 0);

		await fake.tickAsync(1);
		fake.restore();
		await waitFor(() => respawned(logs));

		assert.true(ipc.isStopped());
		assert.equal(replacement.requests[1], ["start", 11]);
	});

	it("keeps the worker when a commit finishes in time", async (context) => {
		const { worker, ipc, logs } = context;
		await startWorker(worker);
		const fake = clock({ toFake: ["setTimeout", "clearTimeout"] });

		await within(worker.onCommit(makeUnit(11)));
		await waitFor(() => ipc.requests.length === 3);
		await fake.tickAsync(30_000);
		fake.restore();

		assert.equal(context.spawned, 1);
		assert.length(logs, 0);
	});

	it("keeps the replacement when a commit times out while it starts", async (context) => {
		const { worker, ipc, subprocesses, terminations, logs } = context;
		await startWorker(worker);

		const start = deferred();
		const replacement = addReplacement(subprocesses);
		replacement.respond = async (method) => (method === "boot" ? undefined : start.promise);
		ipc.exit();

		await waitFor(() => replacement.requests.length === 3);
		const fake = clock({ toFake: ["setTimeout", "clearTimeout"] });

		await within(worker.onCommit(makeUnit(12)));
		await fake.tickAsync(30_000);
		fake.restore();

		assert.equal(context.spawned, 2);
		assert.false(replacement.isStopped());
		assert.length(terminations, 0);

		start.resolve();
		await waitFor(() => respawned(logs));
	});

	it("restarts the commit timeout once the replacement has started", async (context) => {
		const { worker, ipc, subprocesses, logs } = context;
		await startWorker(worker);

		const start = deferred();
		const replacement = addReplacement(subprocesses);
		replacement.respond = async (method) => {
			if (method === "start") {
				return start.promise;
			}

			return method === "commit" ? new Promise(() => {}) : undefined;
		};
		const next = addReplacement(subprocesses);
		ipc.exit();

		await waitFor(() => replacement.requests.length === 3);
		const fake = clock({ toFake: ["setTimeout", "clearTimeout"] });

		await within(worker.onCommit(makeUnit(12)));
		await waitFor(() => replacement.requests.length === 4);
		await fake.tickAsync(25_000);
		start.resolve();
		await waitFor(() => respawned(logs));
		await fake.tickAsync(5_000);

		assert.equal(context.spawned, 2);
		assert.length(
			logs.filter(([, message]) => message === "Respawning the evm-api worker"),
			1,
		);

		await fake.tickAsync(25_000);
		await waitFor(() => context.spawned === 3);
		fake.restore();

		await waitFor(() => respawned(logs, 2));
		assert.true(replacement.isStopped());
		assert.equal(next.requests[1], ["start", 12]);
	});

	it("starts the respawn from any request that finds the worker stopped", async (context) => {
		const { worker, ipc, subprocesses, logs } = context;
		await startWorker(worker);

		const replacement = addReplacement(subprocesses);
		ipc.stop();

		await worker.setPeerCount(5);
		await waitFor(() => respawned(logs));

		assert.equal(context.spawned, 2);
		assert.equal(replacement.requests[1], ["start", 10]);
	});

	it("respawns once when the worker dies with several requests in flight", async (context) => {
		const { worker, ipc, subprocesses, logs } = context;
		await startWorker(worker);

		const replacement = addReplacement(subprocesses);
		const kill = spy(ipc, "kill");
		ipc.respond = async () => new Promise(() => {});

		const requests = [worker.onCommit(makeUnit(11)), worker.setPeerCount(2), worker.onCommit(makeUnit(12))];
		await waitFor(() => ipc.requests.length === 5);
		ipc.exit();

		await within(Promise.all(requests));
		await waitFor(() => respawned(logs));

		kill.calledOnce();
		assert.equal(context.spawned, 2);
		assert.equal(replacement.requests[1], ["start", 12]);
		assert.false(logs.some(([level]) => level === "error"));
	});

	it("skips every request while the worker respawns and restarts it at the latest block", async (context) => {
		const { worker, ipc, subprocesses, logs } = context;
		await startWorker(worker);

		const boot = deferred();
		const replacement = addReplacement(subprocesses);
		replacement.respond = async (method) => (method === "boot" ? boot.promise : undefined);
		ipc.stop();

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
		ipc.stop();

		await worker.onCommit(makeUnit(11));
		await waitFor(() => replacement.requests.length === 3);

		assert.equal(replacement.requests[2], ["setPeerCount", 0]);

		await worker.onCommit(makeUnit(12));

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
		ipc.stop();

		await worker.onCommit(makeUnit(11));
		await waitFor(() => respawned(logs));

		replacement.stop();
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
			ipc.stop();

			await worker.onCommit(makeUnit(11));
			await waitFor(() => terminations.length === 1);

			assert.equal(terminations[0], ["evm-api worker failed to respawn", error]);
			assert.false(respawned(context.logs));

			replacement.stop();
			await assert.resolves(() => worker.setPeerCount(5));
			await assert.resolves(() => worker.onCommit(makeUnit(12)));
			await settle();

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
		ipc.stop();

		await worker.onCommit(makeUnit(11));
		await waitFor(() => terminations.length === 1);

		await assert.resolves(() => worker.setPeerCount(5));
		await assert.resolves(() => worker.onCommit(makeUnit(12)));
		await settle();

		assert.equal(
			replacement.requests.map(([method]) => method),
			["boot"],
		);
	});

	it("terminates the node instead of respawning again when the replacement dies while it starts", async (context) => {
		const { worker, ipc, subprocesses, terminations } = context;
		await startWorker(worker);

		const replacement = addReplacement(subprocesses);
		replacement.respond = async (method) => (method === "start" ? new Promise(() => {}) : undefined);
		ipc.stop();

		await worker.onCommit(makeUnit(11));
		await waitFor(() => replacement.requests.length === 3);

		replacement.stop();
		await worker.onCommit(makeUnit(12));
		await waitFor(() => terminations.length === 1);
		await settle();

		assert.equal(context.spawned, 2);
		assert.length(terminations, 1);
	});

	it("creates no replacement when the worker is disposed while the respawn kills it", async (context) => {
		const { worker, ipc } = context;
		await startWorker(worker);

		const kill = deferred();
		ipc.kill = async () => {
			await kill.promise;

			return 0;
		};
		ipc.stop();

		await worker.onCommit(makeUnit(11));
		const disposed = worker.dispose();
		kill.resolve();
		await within(disposed);

		assert.equal(context.spawned, 1);
	});

	it("kills the booting replacement when the worker is disposed, without terminating the node", async ({
		worker,
		ipc,
		subprocesses,
		terminations,
		logs,
	}) => {
		await startWorker(worker);

		const replacement = addReplacement(subprocesses);
		replacement.respond = async (method) => (method === "boot" ? new Promise(() => {}) : undefined);
		const kill = spy(replacement, "kill");
		const dispose = spy(replacement, "dispose");
		ipc.stop();

		await worker.onCommit(makeUnit(11));
		await waitFor(() => replacement.requests.length === 1);
		await within(worker.dispose());
		await settle();

		kill.calledOnce();
		dispose.calledOnce();
		assert.equal(
			replacement.requests.map(([method]) => method),
			["boot"],
		);
		assert.length(terminations, 0);
		assert.false(respawned(logs));
	});

	it("lets the replacement start before the worker is disposed", async ({ worker, ipc, subprocesses }) => {
		await startWorker(worker);

		const start = deferred();
		const replacement = addReplacement(subprocesses);
		replacement.respond = async (method) => (method === "start" ? start.promise : undefined);
		const kill = spy(replacement, "kill");
		const dispose = spy(replacement, "dispose");
		ipc.stop();

		await worker.onCommit(makeUnit(11));
		await waitFor(() => replacement.requests.length === 3);
		const disposed = worker.dispose();
		await settle();

		dispose.neverCalled();

		start.resolve();
		await within(disposed);

		kill.neverCalled();
		dispose.calledOnce();
		assert.equal(
			replacement.requests.map(([method]) => method),
			["boot", "start", "setPeerCount", "dispose"],
		);
	});

	it("kills the booting replacement without terminating the node when the worker is killed", async ({
		worker,
		ipc,
		subprocesses,
		terminations,
		logs,
	}) => {
		await startWorker(worker);

		const replacement = addReplacement(subprocesses);
		replacement.respond = async (method) => (method === "boot" ? new Promise(() => {}) : undefined);
		ipc.stop();

		await worker.onCommit(makeUnit(11));
		await waitFor(() => replacement.requests.length === 1);
		await worker.kill();
		await settle();

		assert.true(replacement.isStopped());
		assert.equal(
			replacement.requests.map(([method]) => method),
			["boot"],
		);
		assert.length(terminations, 0);
		assert.false(respawned(logs));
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
		ipc.stop();

		await worker.onCommit(makeUnit(11));
		await waitFor(() => disposed !== undefined);
		await within(disposed!);

		dispose.calledOnce();
	});

	for (const [label, prepare] of [
		["before it started", async (worker: Worker) => worker.boot({})],
		[
			"after it failed to start",
			async (worker: Worker, ipc: ReturnType<typeof makeIpc>) => {
				await worker.boot({});
				ipc.respond = async () => {
					throw new Error("start failed");
				};
				await assert.rejects(() => worker.start(10));
			},
		],
		["while it is disposed", async (worker: Worker) => startWorker(worker).then(() => worker.dispose())],
		[
			"after it was killed",
			async (worker: Worker) => startWorker(worker).then(async () => void (await worker.kill())),
		],
	] as const) {
		it(`drops requests without respawning the worker ${label}`, async (context) => {
			const { worker, ipc } = context;

			await prepare(worker, ipc);
			ipc.exit();

			await assert.resolves(() => worker.onCommit(makeUnit(11)));
			await assert.resolves(() => worker.setPeerCount(5));
			await settle();

			assert.equal(context.spawned, 1);
			assert.length(context.logs, 0);
		});
	}
});
