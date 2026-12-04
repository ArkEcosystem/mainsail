import type { Contracts } from "@mainsail/contracts";

import { constants } from "../constants.js";

// Holds the peer's requests to the limits both sides share: at most MAX_REQUESTS_IN_FLIGHT on the
// connection and `maxConcurrentRequests` per route. The peer counts its own requests (see RequestQueue),
// so one more is a violation and not a backlog to work through. A request is in flight from its
// arrival until its response is handed to the socket (see ResponseQueue), not until it has been
// handled: a response the peer does not read waits in our memory, and it keeps its slots while it does.
// The peer cannot have a response before the socket has it, so it never counts fewer requests in
// flight than we do.
export class RequestLimiter {
	readonly #limitsFor: Contracts.P2PWebSocket.RequestLimitsLookup;
	readonly #inFlight = new Map<string, number>();

	#inFlightTotal = 0;

	public constructor(limitsFor: Contracts.P2PWebSocket.RequestLimitsLookup) {
		this.#limitsFor = limitsFor;
	}

	// Takes the slots of a request; throws when the peer has none left. A path we have no route for is
	// held to the connection's limit only.
	public acquire(path: string): void {
		if (this.#inFlightTotal >= constants.MAX_REQUESTS_IN_FLIGHT) {
			throw new Error(`More than ${constants.MAX_REQUESTS_IN_FLIGHT} requests in flight`);
		}

		const limits = this.#limitsFor(path);
		const inFlight = this.#count(path);
		if (limits && inFlight >= limits.maxConcurrentRequests) {
			throw new Error(`More than ${limits.maxConcurrentRequests} ${path} requests in flight`);
		}

		this.#inFlightTotal++;
		this.#inFlight.set(path, inFlight + 1);
	}

	public release(path: string): void {
		this.#inFlightTotal--;
		this.#inFlight.set(path, this.#count(path) - 1);
	}

	#count(path: string): number {
		return this.#inFlight.get(path) ?? 0;
	}
}
