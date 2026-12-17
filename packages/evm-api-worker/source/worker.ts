import type { Contracts } from "@mainsail/contracts";

import { Events, Identifiers } from "@mainsail/constants";
import { inject, injectable, postConstruct } from "@mainsail/container";

const COMMIT_TIMEOUT = 30_000;

@injectable()
export class Worker implements Contracts.Evm.Worker {
	@inject(Identifiers.Application.Instance)
	private readonly app!: Contracts.Kernel.Application;

	@inject(Identifiers.Evm.WorkerSubprocess.Factory)
	private readonly createWorkerSubprocess!: Contracts.Kernel.IPC.SubprocessFactory;

	@inject(Identifiers.Services.EventDispatcher.Service)
	private readonly eventDispatcher!: Contracts.Kernel.EventDispatcher;

	@inject(Identifiers.Services.Log.Service)
	private readonly logger!: Contracts.Kernel.Logger;

	@inject(Identifiers.P2P.Peer.Repository)
	private readonly p2pRepository!: Contracts.P2PService.PeerRepository;

	private ipcSubprocess!: Contracts.Kernel.IPC.Subprocess;

	#flags?: Contracts.Evm.WorkerFlags;
	#blockNumber?: number;
	#started = false;
	#stopping = false;
	#respawning = false;
	#bootPromise?: Promise<void>;
	#respawnPromise?: Promise<void>;
	#disposePromise?: Promise<void>;
	readonly #commitTimeouts = new Set<NodeJS.Timeout>();

	@postConstruct()
	public initialize(): void {
		this.ipcSubprocess = this.#createSubprocess();

		this.eventDispatcher.listen(Events.PeerEvent.Added, this);
		this.eventDispatcher.listen(Events.PeerEvent.Removed, this);
	}

	public async handle(payload: { name: string; data: unknown }): Promise<void> {
		await this.setPeerCount(this.p2pRepository.getActivePeers().length);
	}

	public async boot(flags: Contracts.Evm.WorkerFlags): Promise<void> {
		if (!this.#bootPromise) {
			this.#flags = flags;
			this.#bootPromise = this.ipcSubprocess.sendRequest("boot", flags);
		}

		await this.#bootPromise;
	}

	public async dispose(): Promise<void> {
		this.#stopping = true;

		if (this.#respawning) {
			void this.ipcSubprocess.kill();
		}

		if (!this.#disposePromise) {
			this.#disposePromise = this.#doDispose();
		}

		await this.#disposePromise;
	}

	async #doDispose(): Promise<void> {
		await this.#respawnPromise;

		// Let any work already in flight finish before tearing the worker down, so the
		// dispose doesn't cut off requests that other service providers issued before us.
		await this.ipcSubprocess.drain();

		try {
			await this.ipcSubprocess.sendRequest("dispose");
		} catch {
			// Worker may have died mid-dispose; we still need to terminate the thread.
		}

		// Graceful inner shutdown is done; now terminate the worker thread so it doesn't hang
		// around with an open parentPort listener. After this, isStopped() === true.
		await this.ipcSubprocess.dispose();
	}

	public async kill(): Promise<number> {
		this.#stopping = true;

		return this.ipcSubprocess.kill();
	}

	public getQueueSize(): number {
		return this.ipcSubprocess.getQueueSize();
	}

	public async start(blockNumber: number): Promise<void> {
		this.#blockNumber = blockNumber;
		await this.#send("start", blockNumber);
		this.#started = true;
	}

	async onCommit(unit: Contracts.Processor.ProcessableUnit): Promise<void> {
		this.#blockNumber = unit.blockNumber;

		const timeout = setTimeout(() => this.#respawn("a commit did not finish in time"), COMMIT_TIMEOUT);
		this.#commitTimeouts.add(timeout);

		void this.#sendIfRunning("commit", unit.blockNumber).finally(() => {
			clearTimeout(timeout);
			this.#commitTimeouts.delete(timeout);
		});
	}

	public async setPeerCount(peerCount: number): Promise<void> {
		await this.#sendIfRunning("setPeerCount", peerCount);
	}

	#createSubprocess(): Contracts.Kernel.IPC.Subprocess {
		const subprocess = this.createWorkerSubprocess();

		subprocess.onExit(() => this.#respawn("it exited"));

		return subprocess;
	}

	#isRunning(): boolean {
		return !this.#respawning && !this.ipcSubprocess.isStopped();
	}

	async #sendIfRunning(method: string, ...arguments_: unknown[]): Promise<void> {
		if (!this.#isRunning()) {
			return;
		}

		try {
			await this.#send(method, ...arguments_);
		} catch (error) {
			if (this.#isRunning()) {
				this.logger.error(`evm-api worker failed to ${method}: ${(error as Error).message}`);
			}
		}
	}

	#respawn(reason: string): void {
		if (!this.#started || this.#stopping || this.#respawning) {
			return;
		}

		this.#started = false;
		this.#respawning = true;
		this.#respawnPromise = this.#doRespawn(reason);
	}

	async #doRespawn(reason: string): Promise<void> {
		this.logger.warn(`Respawning the evm-api worker because ${reason}`);

		try {
			await this.ipcSubprocess.kill();

			if (this.#stopping) {
				return;
			}

			this.ipcSubprocess = this.#createSubprocess();
			this.#bootPromise = this.ipcSubprocess.sendRequest("boot", this.#flags);
			await this.#bootPromise;

			if (this.#stopping) {
				return;
			}

			const start = this.ipcSubprocess.sendRequest("start", this.#blockNumber);
			this.#respawning = false;
			void this.setPeerCount(this.p2pRepository.getActivePeers().length);
			await start;
		} catch (error) {
			if (!this.#stopping) {
				void this.app.terminate("evm-api worker failed to respawn", error as Error);
			}

			return;
		}

		this.#started = true;

		for (const timeout of this.#commitTimeouts) {
			timeout.refresh();
		}

		this.logger.info("Respawned the evm-api worker");
	}

	async #send<T>(method: string, ...arguments_: unknown[]): Promise<T> {
		if (!this.#bootPromise) {
			throw new Error("worker request issued before boot()");
		}

		await this.#bootPromise;

		return this.ipcSubprocess.sendRequest<T>(method, ...arguments_);
	}
}
