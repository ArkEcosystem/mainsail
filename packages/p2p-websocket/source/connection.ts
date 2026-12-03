import type { Contracts } from "@mainsail/contracts";

import { Enums, Identifiers } from "@mainsail/constants";
import { inject, injectable } from "@mainsail/container";
import { ConnectionError } from "@mainsail/exceptions";
import { ensureError } from "@mainsail/utils";
import { once } from "node:events";
import WebSocket from "ws";

import { constants } from "./constants.js";
import { Handshake, Heartbeat, RequestLimiter, RequestQueue, RequestTable, ResponseQueue } from "./handlers/index.js";
import { isValidVersion } from "./is-valid-version.js";
import { decode, encode } from "./message.js";

// ws receiver error codes: WS_ERR_UNSUPPORTED_MESSAGE_LENGTH is a frame over maxPayload, every other
// WS_ERR_* code (bad opcode, UTF-8, masking, RSV bits) is a malformed frame; anything else is the socket.
const wsErrorReason = (code: string | undefined): Enums.P2P.CloseReason => {
	if (code === "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH") {
		return Enums.P2P.CloseReason.PayloadTooLarge;
	}

	return code?.startsWith("WS_ERR_") ? Enums.P2P.CloseReason.ProtocolError : Enums.P2P.CloseReason.SocketError;
};

// One per socket, created through Identifiers.P2P.WebSocket.Connection.Factory and set up with init().
@injectable()
export class Connection implements Contracts.P2PWebSocket.Connection {
	@inject(Identifiers.Application.Instance)
	private readonly app!: Contracts.Kernel.Application;

	@inject(Identifiers.P2P.WebSocket.Logger)
	private readonly logger!: Contracts.Kernel.Logger;

	@inject(Identifiers.P2P.WebSocket.Sender)
	private readonly sender!: Contracts.P2PWebSocket.RouteSender;

	@inject(Identifiers.P2P.WebSocket.Router)
	private readonly router!: Contracts.P2PWebSocket.RouteLookup;

	public onRequest?: Contracts.P2PWebSocket.RequestHandler;

	readonly #closeListeners: ((reason: Enums.P2P.CloseReason, error?: Error) => void)[] = [];
	readonly #requestTable = new RequestTable();
	// Our requests and the peer's are held to the same limits: ours wait for a slot, the peer's may not exceed them.
	readonly #requestQueue = new RequestQueue((path) => this.router.get(path));
	readonly #requestLimiter = new RequestLimiter((path) => this.router.get(path));
	readonly #responseQueue = new ResponseQueue((frame, written) => this.#ws.send(frame, written));

	#ws!: WebSocket;
	#handshake!: Handshake;
	#heartbeat!: Heartbeat;
	#direction!: Enums.P2P.Direction;
	#remoteAddress!: string;
	#remoteVersion?: string;

	#state = Enums.P2P.ConnectionState.Handshaking;
	#closeReason?: Enums.P2P.CloseReason;
	#closeError?: Error;
	#closed?: Promise<void>;

	public init(ws: WebSocket, options: Contracts.P2PWebSocket.ConnectionOptions): this {
		this.#ws = ws;
		this.#direction = options.direction;
		this.#remoteAddress = options.remoteAddress;

		this.#handshake = new Handshake({
			direction: options.direction,
			fail: (error) => this.terminate(error.reason, error),
			isValidVersion: (version) => isValidVersion(this.app, version),
			open: (hello) => this.#open(hello),
			reject: (reason) => this.reject(reason),
			send: (message) => this.#send(message),
			version: this.app.version(),
		});

		this.#heartbeat = new Heartbeat({
			direction: options.direction,
			fail: (error) => this.terminate(error.reason, error),
			ping: () => this.#ws.ping(),
		});

		this.#ws.on("message", (data) => this.#onMessage(data));
		// Pongs to the peer's pings are sent by ws itself; these only feed the heartbeat.
		this.#ws.on("ping", () => this.#heartbeat.onPing());
		this.#ws.on("pong", () => this.#heartbeat.onPong());
		this.#ws.on("error", (error) => this.#onError(error));
		this.#ws.on("close", () => this.#onClose());

		return this;
	}

	// Several owners (repository, peer) need to know; listeners run in registration order, once, each
	// whatever becomes of the others.
	public onClose(listener: (reason: Enums.P2P.CloseReason, error?: Error) => void): void {
		this.#closeListeners.push(listener);
	}

	public get direction(): Enums.P2P.Direction {
		return this.#direction;
	}

	public get remoteAddress(): string {
		return this.#remoteAddress;
	}

	public get remoteVersion(): string | undefined {
		return this.#remoteVersion;
	}

	public get state(): Enums.P2P.ConnectionState {
		return this.#state;
	}

	// Waits for the socket to open if it is still connecting, then runs the handshake.
	// Rejects and closes the connection on failure. The state becomes Open inside the handshake.
	public async open(): Promise<void> {
		try {
			await this.#waitForOpen();
			await this.#handshake.start();
		} catch (error) {
			this.terminate(
				error instanceof ConnectionError ? error.reason : Enums.P2P.CloseReason.ProtocolError,
				error as Error,
			);
			throw error;
		}
	}

	// Graceful close; resolves once the socket has emitted "close". Idempotent. A peer that does not
	// answer the closing handshake within CLOSE_TIMEOUT has its socket destroyed.
	public async close(reason: Enums.P2P.CloseReason = Enums.P2P.CloseReason.LocalClose): Promise<void> {
		if (!this.#closed) {
			this.#begin(reason);
			this.#closed = this.#waitForClose();

			if (this.#ws.readyState === WebSocket.OPEN || this.#ws.readyState === WebSocket.CONNECTING) {
				this.#ws.close();

				const cutoff = setTimeout(() => this.#ws.terminate(), constants.CLOSE_TIMEOUT);
				void this.#closed.then(() => clearTimeout(cutoff));
			} else {
				this.#ws.terminate();
			}
		}

		await this.#closed;
	}

	// Typed request through the send middleware; see Sender.
	public async send<TRequest, TResponse>(
		route: Contracts.P2PWebSocket.RouteDefinition<TRequest, TResponse>,
		data: TRequest,
		options: Contracts.P2PWebSocket.SendOptions = {},
	): Promise<TResponse> {
		return this.sender.send(this, route, data, options);
	}

	// Raw request: waits for a slot within the peer's limits, sends a frame and resolves with the peer's
	// response, or rejects on timeout or close. A peer that lets a request time out is treated as gone:
	// the connection is torn down, so every failure of a connection ends in its close and the owner
	// needs only the close to react.
	public async request(
		path: string,
		payload: Buffer,
		options: Contracts.P2PWebSocket.SendOptions = {},
	): Promise<Contracts.P2PWebSocket.Response> {
		if (this.#state !== Enums.P2P.ConnectionState.Open) {
			throw new ConnectionError(Enums.P2P.CloseReason.NotOpen, `Connection is ${this.#state}`);
		}

		await this.#requestQueue.acquire(path);

		try {
			const id = this.#requestTable.reserve();
			const frame = encode({ id, path, payload, type: "request" });
			const response = this.#requestTable.open(id, options.timeout);
			this.#write(frame);

			return await response;
		} catch (error) {
			if (error instanceof ConnectionError && error.reason === Enums.P2P.CloseReason.RequestTimeout) {
				this.terminate(Enums.P2P.CloseReason.RequestTimeout, error);
			}

			throw error;
		} finally {
			this.#requestQueue.release(path);
		}
	}

	// Tells the peer why it is being refused, then terminates once the frame has been flushed.
	// Meant for the acceptor during the handshake; after that a plain close() is enough.
	public reject(reason: Enums.P2P.CloseReason): void {
		if (this.#closed) {
			return;
		}

		this.#begin(reason);
		this.#closed = this.#waitForClose();

		if (this.#ws.readyState === WebSocket.OPEN) {
			this.#ws.send(encode({ reason, type: "reject" }), () => this.#ws.terminate());
		} else {
			this.#ws.terminate();
		}
	}

	// Immediate close without the closing handshake.
	public terminate(reason: Enums.P2P.CloseReason, error?: Error): void {
		if (this.#closed) {
			return;
		}

		this.#begin(reason, error);
		this.#closed = this.#waitForClose();
		this.#ws.terminate();
	}

	#onMessage(data: WebSocket.RawData): void {
		let message: Contracts.P2PWebSocket.Message;
		try {
			message = decode(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
		} catch (error) {
			this.terminate(Enums.P2P.CloseReason.ProtocolError, error as Error);
			return;
		}

		switch (message.type) {
			case "hello": {
				this.#handshake.onHello(message);
				break;
			}
			case "reject": {
				this.#handshake.onReject(message);
				break;
			}
			case "request": {
				void this.#onRequest(message);
				break;
			}
			case "response": {
				// A request of ours is in the table until its response arrives or the connection begins to
				// close, and a close in progress makes terminate() a no-op. What is left is a response to a
				// request we never sent.
				if (!this.#requestTable.onResponse(message)) {
					this.terminate(
						Enums.P2P.CloseReason.ProtocolError,
						new Error(`Response ${message.id} answers no request`),
					);
				}
				break;
			}
		}
	}

	// Requests that arrive before the handshake is done, or beyond what the peer may have in flight, are
	// a protocol violation, not a backlog to work through. A request stays in flight until its response
	// is handed to the socket, which takes one response at a time: a peer that asks without reading the
	// answers runs out of slots instead of filling our memory with them.
	async #onRequest(message: Contracts.P2PWebSocket.RequestMessage): Promise<void> {
		if (this.#state !== Enums.P2P.ConnectionState.Open) {
			this.terminate(Enums.P2P.CloseReason.ProtocolError, new Error("Request before handshake"));
			return;
		}

		try {
			this.#requestLimiter.acquire(message.path);
		} catch (error) {
			this.terminate(Enums.P2P.CloseReason.ProtocolError, error as Error);
			return;
		}

		let response: Contracts.P2PWebSocket.Response;
		try {
			response = this.onRequest
				? await this.onRequest(message.path, message.payload)
				: { payload: Buffer.alloc(0), statusCode: 404 };
		} catch (rawError) {
			const error = ensureError(rawError);
			this.logger.debug(
				`Request ${JSON.stringify(message.path)} from ${this.#remoteAddress} failed: ${error.message}`,
				"p2p",
			);
			response = { payload: Buffer.alloc(0), statusCode: 500 };
		}

		// A socket on its way out is sent nothing; what was in flight on it is gone with the connection.
		if (this.#ws.readyState !== WebSocket.OPEN) {
			return;
		}

		this.#responseQueue.push(
			encode({ id: message.id, payload: response.payload, statusCode: response.statusCode, type: "response" }),
			() => this.#requestLimiter.release(message.path),
		);
	}

	// A close that began during the handshake wins; only an untouched connection opens.
	#open(hello: Contracts.P2PWebSocket.HelloMessage): void {
		if (this.#state === Enums.P2P.ConnectionState.Handshaking) {
			this.#remoteVersion = hello.version;
			this.#state = Enums.P2P.ConnectionState.Open;
			this.#heartbeat.start();
		}
	}

	// ws closes the socket itself on a malformed or oversized frame; the peer, not the network, did that.
	#onError(error: Error & { code?: string }): void {
		const reason = wsErrorReason(error.code);

		this.#handshake.abort(new ConnectionError(reason, error.message, { cause: error }));
		this.terminate(reason, error);
	}

	#onClose(): void {
		// A close the peer began is a finished close as well: nothing is left for close(), reject() or
		// terminate() to do, and none of them may take the connection out of its closed state again.
		this.#closed ??= Promise.resolve();

		this.#heartbeat.stop();
		this.#handshake.abort(new ConnectionError(Enums.P2P.CloseReason.RemoteClose, "Socket closed during handshake"));

		if (this.#closeReason === undefined) {
			this.#closeReason = Enums.P2P.CloseReason.RemoteClose;
		}

		const closed = new ConnectionError(this.#closeReason, "Connection closed", { cause: this.#closeError });
		this.#requestQueue.abort(closed);
		this.#requestTable.abort(closed);
		this.#responseQueue.abort();

		this.#state = Enums.P2P.ConnectionState.Closed;
		this.logger.debug(
			`${this.#direction} connection to ${this.#remoteAddress} closed: ${this.#closeReason}` +
				(this.#closeError ? ` (${this.#closeError.message})` : ""),
			"p2p",
		);
		// A listener that throws keeps no other owner from learning of the close, and its error does not
		// leave through the socket's event, where nothing would catch it.
		for (const listener of this.#closeListeners) {
			try {
				listener(this.#closeReason, this.#closeError);
			} catch (rawError) {
				this.logger.error(
					`A close listener of the connection to ${this.#remoteAddress} failed: ${ensureError(rawError).message}`,
					"p2p",
				);
			}
		}
	}

	#begin(reason: Enums.P2P.CloseReason, error?: Error): void {
		this.#state = Enums.P2P.ConnectionState.Closing;
		this.#closeReason = reason;
		this.#closeError = error;
		this.#heartbeat.stop();

		// A close that starts during the handshake must fail open(), so the owner never sees the connection.
		this.#handshake.abort(new ConnectionError(reason, "Connection closed during handshake", { cause: error }));
		const closed = new ConnectionError(reason, "Connection closed", { cause: error });
		this.#requestQueue.abort(closed);
		this.#requestTable.abort(closed);
		this.#responseQueue.abort();
	}

	// `once` rejects with the socket error if the connection attempt fails, and when the attempt takes
	// longer than CONNECT_TIMEOUT altogether: a server that keeps the attempt alive without ever
	// completing it is cut off like one that stays silent.
	async #waitForOpen(): Promise<void> {
		if (this.#ws.readyState === WebSocket.OPEN) {
			return;
		}

		if (this.#ws.readyState !== WebSocket.CONNECTING) {
			throw new ConnectionError(Enums.P2P.CloseReason.SocketError, "Socket is not open");
		}

		const timeout = new AbortController();
		const timer = setTimeout(() => timeout.abort(), constants.CONNECT_TIMEOUT);

		try {
			await once(this.#ws, "open", { signal: timeout.signal });
		} catch (rawError) {
			const error = ensureError(rawError);
			throw new ConnectionError(
				Enums.P2P.CloseReason.SocketError,
				timeout.signal.aborted ? `Socket did not open within ${constants.CONNECT_TIMEOUT} ms` : error.message,
				{ cause: error },
			);
		} finally {
			clearTimeout(timer);
		}
	}

	// Not `once`: ws emits "error" before "close" when a connecting socket is aborted, and that must not
	// reject the close promise. The error listener from init() handles the error itself.
	async #waitForClose(): Promise<void> {
		if (this.#ws.readyState === WebSocket.CLOSED) {
			return;
		}

		await new Promise<void>((resolve) => this.#ws.once("close", () => resolve()));
	}

	#send(message: Contracts.P2PWebSocket.Message): void {
		this.#write(encode(message));
	}

	#write(frame: Buffer): void {
		if (this.#ws.readyState === WebSocket.OPEN) {
			this.#ws.send(frame);
		}
	}
}
