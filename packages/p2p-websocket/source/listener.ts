import type { Contracts } from "@mainsail/contracts";
import type { Server as HttpServer } from "node:http";
import type { Server as HttpsServer } from "node:https";

import { Enums, Identifiers } from "@mainsail/constants";
import { inject, injectable, multiInject } from "@mainsail/container";
import { IpAddress } from "@mainsail/utils";
import { WebSocketServer } from "ws";

import { constants } from "./constants.js";

// Accepts WebSocket upgrades on a server it does not own and turns them into connections.
// Attach it before the server starts listening, otherwise upgrades in between are refused.
@injectable()
export class Listener implements Contracts.P2PWebSocket.Listener {
	@inject(Identifiers.P2P.WebSocket.Logger)
	private readonly logger!: Contracts.Kernel.Logger;

	@inject(Identifiers.P2P.WebSocket.Connection.Factory)
	private readonly createConnection!: Contracts.P2PWebSocket.ConnectionFactory;

	@inject(Identifiers.P2P.WebSocket.Connection.Repository)
	private readonly repository!: Contracts.P2PWebSocket.ConnectionRepository;

	@inject(Identifiers.P2P.WebSocket.InboundBanList)
	private readonly inboundBanList!: Contracts.P2PWebSocket.InboundBanList;

	@multiInject(Identifiers.P2P.WebSocket.Connection.Verifiers)
	private readonly verifiers!: Contracts.P2PWebSocket.ConnectionVerifier[];

	@inject(Identifiers.P2P.WebSocket.Router)
	private readonly router!: Contracts.P2PWebSocket.Router;

	// Called once the handshake has completed.
	public onConnection?: (connection: Contracts.P2PWebSocket.Connection) => void;

	// Owned by the caller: it is listened on and closed outside the listener.
	#server!: HttpServer | HttpsServer;
	#state = Enums.P2P.ListenerState.Stopped;
	#wss?: WebSocketServer;

	public initialize(server: HttpServer | HttpsServer): void {
		this.#server = server;
	}

	public get state(): Enums.P2P.ListenerState {
		return this.#state;
	}

	public start(): void {
		if (this.#state !== Enums.P2P.ListenerState.Stopped) {
			throw new Error(`Listener cannot start while ${this.#state}`);
		}

		this.#wss = new WebSocketServer({
			maxPayload: constants.MAX_FRAME_LENGTH,
			perMessageDeflate: false,
			server: this.#server,
		});

		// ws re-emits the server's errors here; without a listener they would crash the process.
		this.#wss.on("error", (error) => {
			if (this.#state === Enums.P2P.ListenerState.Listening) {
				this.logger.error(`Listener error: ${error.message}`, "p2p");
			}
		});

		this.#wss.on("connection", (ws, request) => {
			ws.on("error", () => {});

			// A socket that went away before this fires has no address; nothing to key a connection on.
			const remoteAddress = IpAddress.sanitizeRemoteAddress(request.socket.remoteAddress ?? "");
			if (!remoteAddress) {
				this.logger.debug("Dropped an inbound socket without a remote address", "p2p");
				ws.terminate();
				return;
			}

			const connection = this.createConnection(ws, { direction: Enums.P2P.Direction.Inbound, remoteAddress });
			connection.onRequest = (path, payload) => this.router.handle(connection, path, payload);

			const rejection = this.#verify(remoteAddress);
			if (rejection) {
				this.logger.debug(`Rejected inbound socket from ${remoteAddress}: ${rejection}`, "p2p");
				connection.reject(rejection);
				return;
			}

			const acceptedAt = performance.now();
			this.repository.add(connection);
			connection.onClose(() => {
				this.repository.remove(connection);

				if (performance.now() - acceptedAt < constants.MIN_INBOUND_LIFETIME) {
					this.inboundBanList.ban(remoteAddress, Date.now() + constants.SHORT_LIVED_INBOUND_BAN);
				}
			});

			void this.#open(connection);
		});

		this.#state = Enums.P2P.ListenerState.Listening;
	}

	// Closes the inbound connections and detaches from the server. The server itself stays up.
	public async stop(): Promise<void> {
		if (this.#state !== Enums.P2P.ListenerState.Listening) {
			return;
		}

		this.#state = Enums.P2P.ListenerState.Stopping;

		await Promise.all(
			this.repository
				.all()
				.filter((connection) => connection.direction === Enums.P2P.Direction.Inbound)
				.map((connection) => connection.close(Enums.P2P.CloseReason.Shutdown)),
		);

		this.#wss?.close();
		for (const ws of this.#wss?.clients ?? []) {
			ws.terminate();
		}

		this.#wss = undefined;
		this.#state = Enums.P2P.ListenerState.Stopped;
	}

	#verify(remoteAddress: string): Enums.P2P.CloseReason | undefined {
		// Sockets that complete the upgrade while stop() is in progress are dropped.
		if (this.#state !== Enums.P2P.ListenerState.Listening) {
			return Enums.P2P.CloseReason.Shutdown;
		}

		for (const verifier of this.verifiers) {
			const rejection = verifier.verify(remoteAddress, Enums.P2P.Direction.Inbound);
			if (rejection) {
				return rejection;
			}
		}

		return undefined;
	}

	async #open(connection: Contracts.P2PWebSocket.Connection): Promise<void> {
		try {
			await connection.open();
		} catch {
			return; // Already terminated with its reason, which the connection logged on close.
		}

		this.logger.debug(`Accepted inbound connection from ${connection.remoteAddress}`, "p2p");
		this.onConnection?.(connection);
	}
}
