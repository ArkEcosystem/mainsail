import type { Connection } from "./connection.js";
import type { ConnectionVerifier } from "./verifier.js";

export interface ConnectionRepository extends ConnectionVerifier {
	readonly size: number;

	add(connection: Connection): void;
	remove(connection: Connection): void;
	has(ip: string): boolean;
	get(ip: string): Connection | undefined;
	all(): Connection[];
}
