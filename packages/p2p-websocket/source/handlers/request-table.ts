import type { Contracts } from "@mainsail/contracts";

import { Enums } from "@mainsail/constants";
import { ConnectionError } from "@mainsail/exceptions";

import type { ResponseMessage } from "../interfaces/index.js";

import { constants } from "../constants.js";

type Pending = {
	resolve: (response: Contracts.P2PWebSocket.Response) => void;
	reject: (error: ConnectionError) => void;
	timer: NodeJS.Timeout;
};

// Outstanding requests we sent, keyed by id. Ids wrap at uint32 and never clash in practice: a
// request lives for at most its timeout. A timeout measures the peer and not us: when our event loop
// was blocked, the timer that came due meanwhile runs before the sockets are read again, so the
// request fails only if it is still open after one more look at them.
class RequestTable {
	readonly #pending = new Map<number, Pending>();

	#nextId = 1;

	public get size(): number {
		return this.#pending.size;
	}

	// The id of the next request. Reserved apart from the entry so the caller can build the frame first:
	// a request that cannot be put on the wire then leaves no entry behind for its timeout to fail.
	public reserve(): number {
		const id = this.#nextId;
		this.#nextId = this.#nextId >= 0xff_ff_ff_ff ? 1 : this.#nextId + 1;

		return id;
	}

	// Returns the promise the response to the request will settle. The caller sends the frame.
	public async open(
		id: number,
		timeout: number = constants.REQUEST_TIMEOUT,
	): Promise<Contracts.P2PWebSocket.Response> {
		return new Promise<Contracts.P2PWebSocket.Response>((resolve, reject) => {
			const pending: Pending = {
				reject,
				resolve,
				timer: setTimeout(() => {
					setImmediate(() => {
						if (this.#pending.get(id) === pending) {
							this.#pending.delete(id);
							reject(
								new ConnectionError(
									Enums.P2P.CloseReason.RequestTimeout,
									`Request ${id} timed out after ${timeout} ms`,
								),
							);
						}
					});
				}, timeout),
			};

			this.#pending.set(id, pending);
		});
	}

	// Returns false for an id we are not waiting on; what that means is for the caller to say.
	public onResponse(message: ResponseMessage): boolean {
		const pending = this.#pending.get(message.id);
		if (!pending) {
			return false;
		}

		this.#pending.delete(message.id);
		clearTimeout(pending.timer);
		pending.resolve({ payload: message.payload, statusCode: message.statusCode });

		return true;
	}

	// Fails everything still open, e.g. when the connection closes.
	public abort(error: ConnectionError): void {
		for (const [id, pending] of this.#pending) {
			this.#pending.delete(id);
			clearTimeout(pending.timer);
			pending.reject(error);
		}
	}
}

export { RequestTable };
