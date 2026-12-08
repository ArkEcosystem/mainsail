import type { ConnectionVerifier } from "./verifier.js";

export interface BanList extends ConnectionVerifier {
	ban(ip: string, until: number): void;
	banInbound(ip: string, until: number): void;
	unban(ip: string): void;
	isBanned(ip: string): boolean;
	all(): { ip: string; until: number }[];
}
