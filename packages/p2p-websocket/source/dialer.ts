import type { Contracts } from "@mainsail/contracts";

import { Enums, Identifiers } from "@mainsail/constants";
import { inject, injectable, multiInject } from "@mainsail/container";
import { ConnectionError } from "@mainsail/exceptions";
import { IpAddress, randomNumber, sleep } from "@mainsail/utils";
import WebSocket from "ws";

import type { ConnectionRepository } from "./connection-repository.js";
import type { ConnectionFactory } from "./interfaces/index.js";
import type { Router } from "./router.js";

import { constants } from "./constants.js";

// Opens outbound sockets and runs the handshake. Open connections are reported through
// `onConnection`, the same way the listener reports inbound ones, so the caller has one path.
@injectable()
export class Dialer {
	@inject(Identifiers.P2P.WebSocket.Connection.Factory)
	private readonly createConnection!: ConnectionFactory;

	@inject(Identifiers.P2P.WebSocket.Connection.Repository)
	private readonly repository!: ConnectionRepository;

	@multiInject(Identifiers.P2P.WebSocket.Connection.Verifiers)
	private readonly verifiers!: Contracts.P2PWebSocket.ConnectionVerifier[];

	@inject(Identifiers.P2P.WebSocket.Router)
	private readonly router!: Router;

	// Called once the handshake has completed.
	public onConnection?: (connection: Contracts.P2PWebSocket.Connection) => void;

	// Rejects when the socket or the handshake fails; then `onConnection` is not called. A dial refused
	// as a duplicate crossed the peer's own dial to us: after a random pause either the peer's connection
	// has landed, and that is the connection, or we dial once more and go first this time.
	public async dial(url: string): Promise<void> {
		// URL.hostname keeps the brackets of an IPv6 literal; the repository and the verifiers want the bare address.
		const hostname = IpAddress.cleanAddress(new URL(url).hostname);
		const remoteAddress = IpAddress.sanitizeRemoteAddress(hostname) ?? hostname;

		try {
			await this.#dial(url, remoteAddress);
			return;
		} catch (error) {
			if (!(error instanceof ConnectionError) || error.reason !== Enums.P2P.CloseReason.DuplicatePeer) {
				throw error;
			}
		}

		await sleep(randomNumber(constants.DIAL_RETRY_MIN_DELAY, constants.DIAL_RETRY_MAX_DELAY));

		// A connection on its way out still holds the address but is not the peer's connection landing.
		const existing = this.repository.get(remoteAddress);
		if (
			existing &&
			existing.state !== Enums.P2P.ConnectionState.Closing &&
			existing.state !== Enums.P2P.ConnectionState.Closed
		) {
			return;
		}

		await this.#dial(url, remoteAddress);
	}

	// The connection takes the socket while it is still connecting so no frame is missed.
	async #dial(url: string, remoteAddress: string): Promise<void> {
		for (const verifier of this.verifiers) {
			const rejection = verifier.verify(remoteAddress, Enums.P2P.Direction.Outbound);
			if (rejection) {
				throw new ConnectionError(rejection, `Refused to dial ${remoteAddress}: ${rejection}`);
			}
		}

		// No `handshakeTimeout`: the library restarts it on every byte the server sends. The connection
		// gives the socket CONNECT_TIMEOUT to open, whatever arrives in the meantime.
		const ws = new WebSocket(url, {
			maxPayload: constants.MAX_FRAME_LENGTH,
			perMessageDeflate: false,
		});

		const connection = this.createConnection(ws, { direction: Enums.P2P.Direction.Outbound, remoteAddress });
		connection.onRequest = (path, payload) => this.router.handle(connection, path, payload);
		this.repository.add(connection);
		connection.onClose(() => this.repository.remove(connection));

		await connection.open();

		this.onConnection?.(connection);
	}
}
