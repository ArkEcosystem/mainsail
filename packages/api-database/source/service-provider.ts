import { injectable } from "@mainsail/container";
import { Providers } from "@mainsail/kernel";
import { assert, ensureError } from "@mainsail/utils";
import { DataSource } from "typeorm";
import { URL } from "url";

import {
	ApiNodeRepository,
	BlockRepository,
	ConfigurationRepository,
	ContractRepository,
	LegacyColdWalletRepository,
	MultiPaymentRepository,
	PeerRepository,
	PluginRepository,
	PostgresConnectionCredentialsOptions,
	RepositoryDataSource,
	StateRepository,
	SystemRepository,
	TokenActionRepository,
	TokenHolderRepository,
	TokenRepository,
	TokenWhitelistRepository,
	TransactionRepository,
	ValidatorRoundRepository,
	WalletRepository,
} from "./contracts.js";
import { Identifiers } from "./identifiers.js";
import { Migrations } from "./migrations.js";
import {
	ApiNode,
	Block,
	Configuration,
	Contract,
	LegacyColdWallet,
	MultiPayment,
	Peer,
	Plugin,
	State,
	System,
	Token,
	TokenAction,
	TokenHolder,
	TokenWhitelist,
	Transaction,
	ValidatorRound,
	Wallet,
	WalletTokenCount,
} from "./models/index.js";
import {
	makeApiNodeRepository,
	makeBlockRepository,
	makeConfigurationRepository,
	makeContractRepository,
	makeLegacyColdWalletRepository,
	makePeerRepository,
	makePluginRepository,
	makeStateRepository,
	makeSystemRepository,
	makeTokenActionRepository,
	makeTokenHolderRepository,
	makeTokenRepository,
	makeTokenWhitelistRepository,
	makeTransactionRepository,
	makeValidatorRoundRepository,
	makeWalletRepository,
} from "./repositories/index.js";
import { makeMultiPaymentRepository } from "./repositories/multi-payment-repository.js";
import { createExtensions } from "./utils/create-extensions.js";
import { SnakeNamingStrategy } from "./utils/snake-naming-strategy.js";

@injectable()
export class ServiceProvider extends Providers.ServiceProvider {
	public async register(): Promise<void> {
		if (!this.#isEnabled()) {
			return;
		}

		await this.#configureDatabase();
	}

	public async dispose(): Promise<void> {
		if (!this.app.isBound(Identifiers.DataSource)) {
			return;
		}

		await this.app.get<DataSource>(Identifiers.DataSource).destroy();
	}

	async #configureDatabase(): Promise<void> {
		if (this.app.isBound(Identifiers.DataSource)) {
			return;
		}

		const options = this.config().getRequired<PostgresConnectionCredentialsOptions>("database");
		assert.defined(options);

		try {
			const dataSource = new DataSource({
				...options,
				entities: [
					ApiNode,
					Block,
					Configuration,
					Contract,
					Peer,
					Plugin,
					State,
					System,
					Transaction,
					Token,
					TokenAction,
					TokenHolder,
					TokenWhitelist,
					MultiPayment,
					ValidatorRound,
					Wallet,
					WalletTokenCount,
					LegacyColdWallet,
				],
				migrations: [new URL(".", import.meta.url).pathname + "/migrations/*.js"],
				migrationsRun: false,
				namingStrategy: new SnakeNamingStrategy(),
				synchronize: false,
				type: "postgres",
			});

			// Note: this only initializes the connection pool, etc. but does not run migrations.
			// Migrations are handled during bootstrap elsewhere in the main process (see sync.ts)
			await dataSource.initialize();
			await createExtensions(dataSource);

			this.app.bind(Identifiers.DataSource).toConstantValue(dataSource);
			this.app.bind(Identifiers.Migrations).to(Migrations).inSingletonScope();

			// Bind factories to allow creating repositories in a transaction context
			this.app.bind<() => ApiNodeRepository>(Identifiers.ApiNodeRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makeApiNodeRepository(customDataSource),
			);

			this.app.bind<() => BlockRepository>(Identifiers.BlockRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makeBlockRepository(customDataSource),
			);

			this.app.bind<() => ConfigurationRepository>(Identifiers.ConfigurationRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makeConfigurationRepository(customDataSource),
			);

			this.app.bind<() => ContractRepository>(Identifiers.ContractRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makeContractRepository(customDataSource),
			);

			this.app.bind<() => PeerRepository>(Identifiers.PeerRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makePeerRepository(customDataSource),
			);

			this.app.bind<() => PluginRepository>(Identifiers.PluginRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makePluginRepository(customDataSource),
			);

			this.app.bind<() => StateRepository>(Identifiers.StateRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makeStateRepository(customDataSource),
			);

			this.app.bind<() => SystemRepository>(Identifiers.SystemRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makeSystemRepository(customDataSource),
			);

			this.app.bind<() => TransactionRepository>(Identifiers.TransactionRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makeTransactionRepository(customDataSource),
			);

			this.app.bind<() => MultiPaymentRepository>(Identifiers.MultiPaymentRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makeMultiPaymentRepository(customDataSource),
			);

			this.app.bind<() => TokenRepository>(Identifiers.TokenRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makeTokenRepository(customDataSource),
			);

			this.app.bind<() => TokenHolderRepository>(Identifiers.TokenHolderRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makeTokenHolderRepository(customDataSource),
			);

			this.app.bind<() => TokenActionRepository>(Identifiers.TokenActionRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makeTokenActionRepository(customDataSource),
			);

			this.app.bind<() => TokenWhitelistRepository>(Identifiers.TokenWhitelistRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makeTokenWhitelistRepository(customDataSource),
			);

			this.app.bind<() => ValidatorRoundRepository>(Identifiers.ValidatorRoundRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makeValidatorRoundRepository(customDataSource),
			);

			this.app.bind<() => WalletRepository>(Identifiers.WalletRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makeWalletRepository(customDataSource),
			);

			this.app.bind<() => LegacyColdWalletRepository>(Identifiers.LegacyColdWalletRepositoryFactory).toFactory(
				() =>
					(customDataSource: RepositoryDataSource = dataSource) =>
						makeLegacyColdWalletRepository(customDataSource),
			);
		} catch (rawError) {
			await this.app.terminate("Failed to configure database!", ensureError(rawError));
		}
	}

	#isEnabled(): boolean {
		return (
			this.app.name() === "api" ||
			(this.config().getRequired<boolean>("enabled") === true && !this.app.isWorker())
		);
	}
}
