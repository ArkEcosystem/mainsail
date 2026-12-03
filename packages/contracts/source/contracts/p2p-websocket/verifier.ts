import type { Enums } from "@mainsail/constants";

export interface ConnectionVerifier {
	verify(ip: string, direction: Enums.P2P.Direction): Enums.P2P.CloseReason | undefined;
}

export interface SubnetLimitExemption {
	isExempt(ip: string): boolean;
}
