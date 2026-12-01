import type { Contracts } from "@mainsail/contracts";

import { Identifiers } from "@mainsail/constants";
import { inject, injectable, tagged } from "@mainsail/container";
import { TransactionNonceTooHighError } from "@mainsail/exceptions";
import BetterSqlite3 from "better-sqlite3";
import { ensureFileSync } from "fs-extra/esm";

// The date (year, month, day) of the last change of the table; set it to the current date when the table changes.
// The stored pool is a cache: a file written with another schema version is emptied on boot instead of migrated.
const SCHEMA_VERSION = 2026_12_01;

// SQLite returns integers as numbers, which are exact up to this limit. No account reaches a higher nonce,
// so a transaction above the limit could never be applied and is rejected instead of stored.
const MAX_STORED_NONCE = BigInt(Number.MAX_SAFE_INTEGER);

type StoredRow = Omit<Contracts.TransactionPool.StoredTransaction, "nonce"> & { nonce: number };

const toStoredTransaction = (row: StoredRow): Contracts.TransactionPool.StoredTransaction => ({
	...row,
	nonce: BigInt(row.nonce),
});

@injectable()
export class Storage implements Contracts.TransactionPool.Storage {
	@inject(Identifiers.ServiceProvider.Configuration)
	@tagged("plugin", "transaction-pool-service")
	private readonly configuration!: Contracts.Kernel.PluginConfiguration;

	#database!: BetterSqlite3.Database;
	#addTransactionStatement!: BetterSqlite3.Statement<Contracts.TransactionPool.StoredTransaction>;
	#hasTransactionStatement!: BetterSqlite3.Statement<{ hash: string }>;
	#getAllTransactionsStatement!: BetterSqlite3.Statement<[], StoredRow>;
	#getOldTransactionsStatement!: BetterSqlite3.Statement<{ blockNumber: number }, StoredRow>;
	#removeTransactionStatement!: BetterSqlite3.Statement<{ hash: string }>;
	#removeTransactionsTransaction!: BetterSqlite3.Transaction<(hashes: string[]) => void>;
	#flushStatement!: BetterSqlite3.Statement;

	public boot(): void {
		const filename = this.configuration.getRequired<string>("storage");

		if (filename === ":memory:") {
			this.#database = new BetterSqlite3(":memory:");
		} else {
			ensureFileSync(filename);
			this.#database = new BetterSqlite3(filename);
		}

		this.#dropTablesOfOtherSchemaVersion();

		const table = "pool";
		this.#database.exec(`
            PRAGMA journal_mode = WAL;

            CREATE TABLE IF NOT EXISTS ${table}(
                n                  INTEGER      PRIMARY KEY AUTOINCREMENT,
                blockNumber        INTEGER      NOT NULL,
                hash               VARCHAR(64)  NOT NULL,
                senderAddress      VARCHAR(42)  NOT NULL,
                nonce              INTEGER      NOT NULL,
                serialized         BLOB         NOT NULL
            );

            CREATE UNIQUE INDEX IF NOT EXISTS ${table}_hash ON ${table} (hash);
            CREATE INDEX IF NOT EXISTS ${table}_blockNumber ON ${table} (blockNumber);
        `);

		this.#addTransactionStatement = this.#database.prepare(
			`INSERT INTO ${table} (blockNumber, hash, senderAddress, nonce, serialized) VALUES (:blockNumber, :hash, :senderAddress, :nonce, :serialized)`,
		);

		this.#hasTransactionStatement = this.#database
			.prepare(`SELECT COUNT(*) FROM ${table} WHERE hash = :hash`)
			.pluck(true);

		this.#getAllTransactionsStatement = this.#database.prepare<[], StoredRow>(
			`SELECT blockNumber, hash, nonce, senderAddress, serialized FROM ${table} ORDER BY n`,
		);

		this.#getOldTransactionsStatement = this.#database.prepare<{ blockNumber: number }, StoredRow>(
			`SELECT blockNumber, hash, nonce, senderAddress, serialized FROM ${table} WHERE blockNumber <= :blockNumber ORDER BY n DESC`,
		);

		this.#removeTransactionStatement = this.#database.prepare(`DELETE FROM ${table} WHERE hash = :hash`);
		this.#removeTransactionsTransaction = this.#database.transaction((hashes: string[]) => {
			for (const hash of hashes) {
				this.#removeTransactionStatement.run({ hash });
			}
		});

		this.#flushStatement = this.#database.prepare(`DELETE FROM ${table}`);
	}

	public dispose(): void {
		this.#database.close();
	}

	public addTransaction(storedTransaction: Contracts.TransactionPool.StoredTransaction): void {
		if (storedTransaction.nonce > MAX_STORED_NONCE) {
			throw new TransactionNonceTooHighError(storedTransaction, MAX_STORED_NONCE);
		}

		this.#addTransactionStatement.run(storedTransaction);
	}

	public hasTransaction(hash: string): boolean {
		return !!this.#hasTransactionStatement.get({ hash });
	}

	public getAllTransactions(): Iterable<Contracts.TransactionPool.StoredTransaction> {
		// Grouped and sorted here instead of in SQL, which would sort the serialized blobs through temp files.
		const senders = new Map<string, StoredRow[]>();

		for (const row of this.#getAllTransactionsStatement.all()) {
			const rows = senders.get(row.senderAddress);

			if (rows) {
				rows.push(row);
			} else {
				senders.set(row.senderAddress, [row]);
			}
		}

		return [...senders.values()].flatMap((rows) =>
			rows.sort((a, b) => a.nonce - b.nonce).map((row) => toStoredTransaction(row)),
		);
	}

	public getOldTransactions(blockNumber: number): Iterable<Contracts.TransactionPool.StoredTransaction> {
		return this.#getOldTransactionsStatement.all({ blockNumber }).map((row) => toStoredTransaction(row));
	}

	public removeTransaction(hash: string): void {
		this.#removeTransactionStatement.run({ hash });
	}

	public removeTransactions(hashes: string[]): void {
		this.#removeTransactionsTransaction(hashes);
	}

	public flush(): void {
		this.#flushStatement.run();
	}

	public getDatabase(): BetterSqlite3.Database {
		return this.#database;
	}

	#dropTablesOfOtherSchemaVersion(): void {
		if (this.#database.pragma("user_version", { simple: true }) === SCHEMA_VERSION) {
			return;
		}

		this.#database.transaction(() => {
			const tables = this.#database
				.prepare<[], { name: string }>(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
				)
				.all();

			for (const { name } of tables) {
				this.#database.exec(`DROP TABLE "${name}"`);
			}

			this.#database.pragma(`user_version = ${SCHEMA_VERSION}`);
		})();
	}
}
