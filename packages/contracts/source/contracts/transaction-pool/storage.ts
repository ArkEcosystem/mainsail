export type StoredTransaction = {
	blockNumber: number;
	hash: string;
	nonce: bigint;
	senderPublicKey: string;
	serialized: Buffer;
};

export interface Storage {
	addTransaction(storedTransaction: StoredTransaction): void;
	hasTransaction(hash: string): boolean;
	getAllTransactions(): Iterable<StoredTransaction>;
	getOldTransactions(blockNumber: number, limit?: number): Iterable<StoredTransaction>;
	removeTransaction(hash: string): void;
	removeTransactions(hashes: string[]): void;
	flush(): void;
}
