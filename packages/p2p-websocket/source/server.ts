import type { Contracts } from "@mainsail/contracts";
import type { Socket } from "node:net";

import { Identifiers } from "@mainsail/constants";
import { inject, injectable, tagged } from "@mainsail/container";
import { ensureError } from "@mainsail/utils";
import { once } from "node:events";
import { createServer, type Server as HttpServer } from "node:http";

import type { ConnectionRepository } from "./connection-repository.js";
import type { Listener } from "./listener.js";

import { constants } from "./constants.js";
import { CloseReason } from "./enums.js";

// Owns the HTTP server and its lifecycle; the listener only accepts upgrades on it.
// initialize() is called by the service provider, boot() and dispose() by the bootstrapper.
const NAME = "P2P Server";

@injectable()
export class Server {
	@inject(Identifiers.Application.Instance)
	private readonly app!: Contracts.Kernel.Application;

	@inject(Identifiers.Services.Log.Service)
	private readonly logger!: Contracts.Kernel.Logger;

	@inject(Identifiers.ServiceProvider.Configuration)
	@tagged("plugin", "p2p-websocket")
	private readonly configuration!: Contracts.Kernel.PluginConfiguration;

	@inject(Identifiers.P2P.WebSocket.Listener)
	private readonly listener!: Listener;

	@inject(Identifiers.P2P.WebSocket.Connection.Repository)
	private readonly repository!: ConnectionRepository;

	// The sockets the server holds, counted by the address they come from.
	readonly #sockets = new Map<string | undefined, number>();

	#hostname!: string;
	#port!: number;
	#http!: HttpServer;

	public initialize(): void {
		this.#hostname = this.configuration.getRequired<string>("server.hostname");
		this.#port = this.configuration.getRequired<number>("server.port");
		this.#http = this.#createHttpServer();
		this.listener.initialize(this.#http);
	}

	public async boot(): Promise<void> {
		try {
			this.listener.start();
			await this.#listen();
			this.logger.info(`${NAME} started at ${this.#hostname}:${this.#port}`, "p2p");
		} catch (rawError) {
			await this.listener.stop();
			await this.app.terminate(`Failed to start ${NAME}!`, ensureError(rawError));
		}
	}

	public async dispose(): Promise<void> {
		try {
			await this.listener.stop();
			// The listener closed the inbound side; whatever is left was dialed by us.
			await Promise.all(this.repository.all().map((connection) => connection.close(CloseReason.Shutdown)));
			await this.#close();
			this.logger.info(`${NAME} stopped at ${this.#hostname}:${this.#port}`, "p2p");
		} catch (rawError) {
			this.app.fail(`Failed to stop ${NAME}!`, ensureError(rawError));
		}
	}

	// Serves nothing over plain HTTP; only the WebSocket upgrade is accepted. A socket gets the time a
	// dialer gets to ask for it: the runtime's own limits would keep one that says nothing for over a
	// minute, and the transport's rules only start with the upgrade.
	#createHttpServer(): HttpServer {
		const server = createServer(
			{
				connectionsCheckingInterval: constants.CONNECT_CHECK_INTERVAL,
				headersTimeout: constants.CONNECT_TIMEOUT,
			},
			(_, response) => {
				response.writeHead(426, { Connection: "close", Upgrade: "websocket" }).end();
			},
		);

		server.maxConnections =
			this.configuration.getRequired<number>("server.maxInboundConnections") + constants.MAX_PENDING_SOCKETS;
		server.on("connection", (socket) => this.#onSocket(socket));

		return server;
	}

	// An address gets MAX_SOCKETS_PER_ADDRESS sockets, whatever it does with them; one more is dropped
	// before it has said a word. The transport's own rules only see a socket after its upgrade, so they
	// do not keep an address from opening sockets it never upgrades.
	#onSocket(socket: Socket): void {
		const address = socket.remoteAddress;
		const held = this.#held(address);

		if (held >= constants.MAX_SOCKETS_PER_ADDRESS) {
			socket.destroy();
			return;
		}

		this.#sockets.set(address, held + 1);

		socket.once("close", () => {
			const left = this.#held(address) - 1;

			if (left > 0) {
				this.#sockets.set(address, left);
			} else {
				this.#sockets.delete(address);
			}
		});
	}

	#held(address: string | undefined): number {
		return this.#sockets.get(address) ?? 0;
	}

	// Resolves once the server is listening; `once` rejects with the listen error (busy port, EACCES, ...).
	async #listen(): Promise<void> {
		this.#http.listen(this.#port, this.#hostname);
		await once(this.#http, "listening");
	}

	// Resolves once the port is released. The connections are closed by now; what the server still holds
	// are sockets that have not completed a request, among them ones that never sent a byte, and it
	// would wait for every one of them. They are dropped so this does not hang.
	async #close(): Promise<void> {
		if (!this.#http.listening) {
			return;
		}

		this.#http.close();
		this.#http.closeAllConnections();
		await once(this.#http, "close");
	}
}
