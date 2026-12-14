import type { Contracts } from "@mainsail/contracts";
import { Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { KeyPairFactory } from "@mainsail/crypto-key-pair-ecdsa";
import { describe } from "@mainsail/test-runner";
import { Factories } from "@mainsail/test-factories";
import { ethers } from "ethers";
import type { Hex } from "viem";
import { createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import crypto from "../config/core/crypto.json";
import { secrets } from "../config/core/validators.json";
import { EthersClient, LocalClient, ViemClient } from "./clients/index.js";
import { Client } from "./types";

const URL = "http://127.0.0.1:4008/api";
const TX_INCLUDE_DELAY = 5000;
const EMPTY_CONTRACT_INIT_CODE = "0x60006000f3";

describe<{
	app: Application;
	localClient: LocalClient;
	clients: Client[];
	privateKeys: string[];
	address: string;
}>("General", ({ beforeEach, it, assert, nock }) => {
	beforeEach(async (context) => {
		nock.enableNetConnect();
		context.localClient = new LocalClient(URL);
		context.clients = [context.localClient];
		context.clients = [context.localClient, new EthersClient(URL), new ViemClient(URL)];

		const app = new Application();
		context.app = app;
		app.bind(Identifiers.Cryptography.Configuration).toConstantValue({});

		const keyPairFactory = app.resolve(KeyPairFactory);
		const keyPairs = await Promise.all(secrets.map((secret) => keyPairFactory.fromMnemonic(secret)));
		context.privateKeys = keyPairs.map(({ privateKey }) => `0x${privateKey}`);
		context.address = ethers.computeAddress(`0x${keyPairs[0].publicKey}`);
	});

	it("Transactions - transfer should be accepted", async ({ localClient, clients, address }) => {
		const factoryBuilder = new Factories.FactoryBuilder();
		await Factories.Factories.registerTransactionFactory(factoryBuilder, crypto);
		let nonce = await localClient.getNonce(address);

		const ids: string[] = [];

		for (const client of clients) {
			const transaction: Contracts.Crypto.Transaction = await (
				await factoryBuilder
					.get("Transfer")
					.withOptions({
						nonce: nonce++,
						passphrase: secrets[0],
					})
					.withStates("sign")
					.make()
			).build();

			const serialized = `0x${transaction.serialized.toString("hex")}`;

			const result = await client.sendTx(serialized);
			ids.push(result);

			assert.equal(`0x${transaction.hash}`, result);
		}

		await new Promise((resolve) => {
			setTimeout(resolve, TX_INCLUDE_DELAY);
		});

		for (const id of ids) {
			const receipt = await localClient.getReceipt(id);

			assert.equal(receipt.status, "0x1");
		}
	});

	it("Transactions - deployments signed by ethers and viem should be accepted", async ({
		localClient,
		privateKeys,
	}) => {
		const ethersWallet = new ethers.Wallet(privateKeys[1], new ethers.JsonRpcProvider(URL));
		const viemWallet = createWalletClient({
			account: privateKeyToAccount(privateKeys[2] as Hex),
			transport: http(URL),
		});

		const ids = [
			(await ethersWallet.sendTransaction({ data: EMPTY_CONTRACT_INIT_CODE })).hash,
			await viemWallet.sendTransaction({ chain: null, data: EMPTY_CONTRACT_INIT_CODE }),
		];

		await new Promise((resolve) => {
			setTimeout(resolve, TX_INCLUDE_DELAY);
		});

		for (const id of ids) {
			const receipt = await localClient.getReceipt(id);

			assert.equal(receipt?.status, "0x1");
		}
	});
});
