import type { ConnectionVerifier } from "./verifier.js";

export interface InboundBanList extends ConnectionVerifier {
	ban(ip: string, until: number): void;
}
