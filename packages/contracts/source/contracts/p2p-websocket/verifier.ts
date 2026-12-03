import type { Enums } from "@mainsail/constants";

// One check run before a socket is accepted (inbound) or dialed (outbound). Returning a reason rejects
// the socket; `undefined` passes it on to the next verifier.
export interface ConnectionVerifier {
	verify(ip: string, direction: Enums.P2P.Direction): Enums.P2P.CloseReason | undefined;
}

// Addresses the limit of connections per subnet does not apply to. The transport knows none; whoever
// does binds this under Identifiers.P2P.WebSocket.Connection.SubnetLimitExemption.
export interface SubnetLimitExemption {
	isExempt(ip: string): boolean;
}
