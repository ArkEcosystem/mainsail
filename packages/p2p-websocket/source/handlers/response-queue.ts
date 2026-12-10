import type { Contracts } from "@mainsail/contracts";

type Waiting = {
	frame: Buffer;
	onSend: () => void;
};

// Our responses on their way to the socket, which is handed one at a time and the next one only when
// that has been written. What the peer has not read therefore waits here, where it still counts as the
// peer's request in flight (see RequestLimiter), and not in the socket's buffer, which grows without
// anybody counting. The caller learns of the hand-over and not of the write: sockets confirm writes in
// batches, so a peer can have read a response well before we are told that it was written.
export class ResponseQueue {
	// Hands a frame to the socket; `written` is called once the socket has written it, or has gone with it.
	readonly #send: Contracts.P2PWebSocket.ResponseSender;
	readonly #waiting: Waiting[] = [];

	#sending = false;

	public constructor(send: Contracts.P2PWebSocket.ResponseSender) {
		this.#send = send;
	}

	// `onSend` is called the moment the response is handed to the socket.
	public push(frame: Buffer, onSend: () => void): void {
		this.#waiting.push({ frame, onSend });

		if (!this.#sending) {
			this.#next();
		}
	}

	// Drops everything still waiting, e.g. when the connection closes.
	public abort(): void {
		this.#waiting.length = 0;
	}

	#next(): void {
		const next = this.#waiting.shift();
		this.#sending = next !== undefined;

		if (next) {
			next.onSend();
			this.#send(next.frame, () => this.#next());
		}
	}
}
