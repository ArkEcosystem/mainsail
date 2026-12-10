import type { ConnectionVerifier } from "./verifier.js";

export interface BanList extends ConnectionVerifier {
	ban(ip: string): void;
	unban(ip: string): void;
	isBanned(ip: string): boolean;
	all(): { ip: string; until: number }[];
}
