import type { Contracts } from "@mainsail/contracts";

import { Enums, Identifiers } from "@mainsail/constants";
import { inject, injectable, tagged } from "@mainsail/container";
import { assert, ensureError, http, HttpError } from "@mainsail/utils";

import { constants } from "./constants.js";

@injectable()
export class PeerVerifier implements Contracts.P2PService.PeerVerifier {
	@inject(Identifiers.P2P.Peer.Communicator)
	private readonly communicator!: Contracts.P2PService.PeerCommunicator;

	@inject(Identifiers.P2P.Peer.Disposer)
	private readonly peerDisposer!: Contracts.P2PService.PeerDisposer;

	@inject(Identifiers.Cryptography.Configuration)
	private readonly cryptoConfiguration!: Contracts.Crypto.Configuration;

	@inject(Identifiers.State.Store)
	private readonly stateStore!: Contracts.State.Store;

	@inject(Identifiers.Database.Service)
	private readonly database!: Contracts.Database.DatabaseService;

	@inject(Identifiers.Cryptography.Commit.Factory)
	private readonly commitFactory!: Contracts.Crypto.CommitFactory;

	@inject(Identifiers.ServiceProvider.Configuration)
	@tagged("plugin", "p2p-service")
	private readonly configuration!: Contracts.Kernel.PluginConfiguration;

	@inject(Identifiers.P2P.Logger)
	private readonly logger!: Contracts.P2PService.Logger;

	public async verify(peer: Contracts.P2PService.Peer): Promise<boolean> {
		try {
			const status = await this.communicator.getStatus(peer);

			this.#verifyConfig(status.config);

			await this.#verifyHighestCommonBlock(peer, status.state);

			await this.#verifyServer(peer);

			await this.#verifyTransactionPool(peer);

			peer.plugins = status.config.plugins;

			return true;
		} catch (rawError) {
			const error = ensureError(rawError);
			this.logger.debugExtra(`Peer ${peer.ip} verification failed: ${error.message}`, "p2p");

			this.peerDisposer.banPeer(peer.ip, error);

			return false;
		}
	}

	#verifyConfig(config: Contracts.P2PService.PeerConfig): void {
		if (config.network.nethash !== this.cryptoConfiguration.getNetwork().nethash) {
			throw new Error("Invalid nethash");
		}

		// TODO: Verify genesis block id
	}

	async #verifyHighestCommonBlock(
		peer: Contracts.P2PService.Peer,
		state: Contracts.P2PService.PeerState,
	): Promise<void> {
		const block = this.stateStore.getLastBlock();

		const blockNumberToRequest = state.blockNumber < block.number ? state.blockNumber : block.number;

		const { blocks } = await this.communicator.getBlocks(peer, { fromBlockNumber: blockNumberToRequest, limit: 1 });

		if (blocks.length !== 1) {
			throw new Error("Failed to get blocks from peer");
		}

		// TODO: Support header only requests
		const receivedCommit = await this.commitFactory.fromBytes(blocks[0]);

		const blockToCompare =
			block.number === blockNumberToRequest ? block : await this.database.getBlock(blockNumberToRequest);

		assert.defined(blockToCompare);

		if (receivedCommit.block.number !== blockToCompare.number) {
			throw new Error("Received block does not match the requested block number");
		}

		if (receivedCommit.block.hash !== blockToCompare.hash) {
			throw new Error("Received block does not match the requested hash. Peer is on a different chain.");
		}
	}

	async #verifyServer(peer: Contracts.P2PService.Peer): Promise<void> {
		if (peer.connection?.direction !== Enums.P2P.Direction.Inbound) {
			return;
		}

		try {
			await http.get(`http://${peer.ip}:${peer.port}`, {
				maxContentLength: constants.PORT_CHECK_MAX_RESPONSE_BYTES,
				signal: AbortSignal.timeout(constants.PORT_CHECK_TIMEOUT),
				timeout: constants.PORT_CHECK_TIMEOUT,
			});
		} catch (rawError) {
			const error = ensureError(rawError);

			if (error instanceof HttpError && error.response.statusCode === 426) {
				return;
			}

			throw new Error(`P2P server is not reachable: ${error.message}`);
		}

		throw new Error("P2P server is not reachable: the port does not ask for a WebSocket upgrade");
	}

	async #verifyTransactionPool(peer: Contracts.P2PService.Peer): Promise<void> {
		const port = this.configuration.getRequired<number>("transactionPoolPort");

		try {
			await http.get(`http://${peer.ip}:${port}/api/configuration`, {
				maxContentLength: constants.PORT_CHECK_MAX_RESPONSE_BYTES,
				signal: AbortSignal.timeout(constants.PORT_CHECK_TIMEOUT),
				timeout: constants.PORT_CHECK_TIMEOUT,
			});
		} catch (rawError) {
			const error = ensureError(rawError);

			if (error instanceof HttpError && error.response.statusCode === 429) {
				return;
			}

			throw new Error(`Transaction pool API is not reachable: ${error.message}`);
		}
	}
}
