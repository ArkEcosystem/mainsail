import type { Contracts } from "@mainsail/contracts";
import type { Server as HttpServer } from "node:http";

import { Identifiers } from "@mainsail/constants";
import { injectable, multiInject } from "@mainsail/container";
import { Application, Providers } from "@mainsail/kernel";
import net from "node:net";
import WebSocket from "ws";

import type { ConnectionRepository } from "../../source/connection-repository.js";
import type { Message } from "../../source/interfaces/index.js";
import type { Service } from "../../source/service.js";

import { constants } from "../../source/constants.js";
import { defaults } from "../../source/defaults.js";
import { IpVerifier } from "../../source/ip-verifier.js";
import { decode, encode } from "../../source/message.js";
import { ServiceProvider } from "../../source/service-provider.js";

// The transport as it ships, on real sockets of this machine. A node listens on a free port; clients and
// plain TCP sockets reach it from addresses of the loopback network, each call from a /24 of its own
// unless it names one, so that the rules about addresses and subnets apply as they would on a network.
// That needs a system where all of 127.0.0.0/8 is local, which Linux is.

export const sleep = async (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const until = async (condition: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<boolean> => {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await condition()) {
			return true;
		}
		await sleep(5);
	}

	return condition();
};

// Everything a test opened; closed again by cleanup().
const nodes: Node[] = [];
const sockets: { destroy(): void }[] = [];
const servers: net.Server[] = [];
let restoreConstants: (() => void)[] = [];

let sources = 0;
export const nextSource = (): string => {
	sources++;

	return `127.${10 + (sources >> 8)}.${sources & 255}.7`;
};

// The transport's own numbers for one test, e.g. a timeout short enough to wait for. What the server
// reads when it is created has to be set before the node is started.
export const override = (values: Partial<typeof constants>): void => {
	const previous = { ...constants };
	Object.assign(constants, values);
	restoreConstants.push(() => Object.assign(constants, previous));
};

const freePort = async (): Promise<number> =>
	new Promise((resolve) => {
		const server = net.createServer();
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address() as net.AddressInfo;
			server.close(() => resolve(port));
		});
	});

const identity = { deserialize: (payload: Buffer) => payload, serialize: (payload: Buffer) => payload };

// A route that carries bytes as they are.
export const makeRoute = (
	path: string,
	handle: (connection: Contracts.P2PWebSocket.Connection, data: Buffer) => Promise<Buffer>,
	overrides: object = {},
): Contracts.P2PWebSocket.Route<Buffer, Buffer> =>
	({
		codec: { request: identity, response: identity },
		handle,
		maxConcurrentRequests: 4,
		maxPayload: { request: 64 * 1024, response: 2 * 1024 * 1024 },
		maxQueuedRequests: 4,
		path,
		schema: { request: {}, response: {} },
		...overrides,
	}) as Contracts.P2PWebSocket.Route<Buffer, Buffer>;

@injectable()
class Verifiers {
	@multiInject(Identifiers.P2P.WebSocket.Connection.Verifiers)
	public readonly all!: object[];
}

export type Node = Awaited<ReturnType<typeof startNode>>;

// `loopback` lets the node connect with 127.0.0.1, which the address rule refuses: two nodes on one
// machine can only see each other as that. Everything else stays as shipped.
export const startNode = async (
	options: {
		loopback?: boolean;
		routes?: Contracts.P2PWebSocket.Route<Buffer, Buffer>[];
		server?: object;
		version?: string;
	} = {},
) => {
	const logs: string[] = [];
	const port = await freePort();
	const log = (level: string) => (message: string) => void logs.push(`${level}: ${message}`);

	const app = new Application();
	app.bind(Identifiers.Application.Version).toConstantValue(options.version ?? "0.0.1");
	app.bind(Identifiers.Services.Log.Service).toConstantValue({
		alert: log("alert"),
		debug: log("debug"),
		error: log("error"),
		info: log("info"),
		notice: log("notice"),
		warn: log("warn"),
	});
	app.bind(Identifiers.Services.EventDispatcher.Service).toConstantValue({
		dispatch: async () => {},
		forget: () => {},
		listen: () => {},
	});
	app.bind(Identifiers.Cryptography.Configuration).toConstantValue({
		getMilestone: () => ({}),
		getNetwork: () => ({ name: "devnet" }),
	});
	app.bind(Identifiers.ServiceProvider.Configuration)
		.toConstantValue(
			new Providers.PluginConfiguration().from("", {
				...defaults,
				logger: { enabled: true },
				server: { ...defaults.server, hostname: "0.0.0.0", port, ...options.server },
			}),
		)
		.whenTagged("plugin", "p2p-websocket");

	await app.resolve(ServiceProvider).register();

	if (options.loopback) {
		const ipVerifier = app.resolve(Verifiers).all.find((verifier) => verifier instanceof IpVerifier) as IpVerifier;
		ipVerifier.verify = () => undefined;
	}

	// The HTTP server is the transport's own; it is caught on its way to the listener.
	let http!: HttpServer;
	const listener = app.get<any>(Identifiers.P2P.WebSocket.Listener);
	const initialize = listener.initialize.bind(listener);
	listener.initialize = (server: HttpServer) => {
		http = server;
		initialize(server);
	};

	const service = app.get<Service>(Identifiers.P2P.WebSocket.Service);
	const repository = app.get<ConnectionRepository>(Identifiers.P2P.WebSocket.Connection.Repository);
	service.initialize();
	for (const route of options.routes ?? [makeRoute("echo", async (_, data) => data)]) {
		service.registerRoute(route);
	}
	await service.boot();

	const node = {
		app,
		// The last line the transport logged about a connection that closed.
		closeLine: (): string => logs.filter((line) => line.includes("closed:")).at(-1) ?? "",
		// The TCP sockets the server holds, upgraded or not.
		held: async (): Promise<number> => new Promise((resolve) => http.getConnections((_, count) => resolve(count))),
		http: () => http,
		logs,
		port,
		repository,
		service,
		url: `ws://127.0.0.1:${port}`,
	};
	nodes.push(node as Node);

	return node;
};

export const hello = (version = "0.0.1", protocolVersion = constants.PROTOCOL_VERSION): Message => ({
	protocolVersion,
	type: "hello",
	version,
});

// A peer that can say anything. Records what the node sends and how the socket ends.
export class Client {
	public readonly frames: any[] = [];
	public closed = false;

	#pings?: NodeJS.Timeout;

	private constructor(
		public readonly ws: WebSocket,
		public readonly source: string,
	) {
		ws.on("message", (data: Buffer) => this.frames.push(decode(data)));
		ws.on("error", () => {});
		ws.on("close", () => {
			clearInterval(this.#pings);
			this.closed = true;
		});
	}

	public static async connect(port: number, source = nextSource()): Promise<Client> {
		const ws = new WebSocket(`ws://127.0.0.1:${port}`, { localAddress: source, perMessageDeflate: false });
		const client = new Client(ws, source);
		sockets.push({ destroy: () => client.destroy() });

		await new Promise<void>((resolve, reject) => {
			ws.once("open", () => resolve());
			ws.once("error", reject);
		});

		return client;
	}

	public send(message: Message): void {
		this.ws.send(encode(message));
	}

	// The dialer's side of the heartbeat.
	public startPings(everyMs: number = constants.HEARTBEAT_INTERVAL): void {
		this.#pings = setInterval(() => this.ws.readyState === WebSocket.OPEN && this.ws.ping(), everyMs);
	}

	// True when the node answered with its hello.
	public async handshake(version = "0.0.1"): Promise<boolean> {
		this.send(hello(version));
		await until(() => this.frames.length > 0 || this.closed);

		return this.frames.some((frame) => frame.type === "hello");
	}

	public async request(path: string, payload: Buffer, id: number): Promise<any> {
		this.send({ id, path, payload, type: "request" });
		await until(() => this.closed || this.response(id) !== undefined);

		return this.response(id);
	}

	public response(id: number): any {
		return this.frames.find((frame) => frame.type === "response" && frame.id === id);
	}

	// The reason the node gave for refusing the socket, if it gave one.
	public rejection(): string | undefined {
		return this.frames.find((frame) => frame.type === "reject")?.reason;
	}

	public async waitClose(timeoutMs = 3000): Promise<boolean> {
		return until(() => this.closed, timeoutMs);
	}

	public destroy(): void {
		clearInterval(this.#pings);
		this.ws.terminate();
	}
}

// A connected peer that has said hello.
export const connectPeer = async (node: Node, source = nextSource()): Promise<Client> => {
	const client = await Client.connect(node.port, source);
	await client.handshake();

	return client;
};

// A plain TCP socket to the node, which reads, so that it notices the node closing it.
export const tcp = async (port: number, options: { source?: string; write?: string } = {}): Promise<net.Socket> => {
	const socket = net.connect({ host: "127.0.0.1", localAddress: options.source ?? nextSource(), port });
	sockets.push(socket);
	socket.on("error", () => {});
	socket.resume();
	await new Promise((resolve) => {
		socket.once("connect", resolve);
		socket.once("close", resolve);
	});
	if (options.write) {
		socket.write(options.write);
	}

	return socket;
};

// A TCP server that is not a node; `serve` gets every socket. Returns the URL a node dials to reach it.
export const startTcpServer = async (serve: (socket: net.Socket) => void): Promise<string> => {
	const server = net.createServer((socket) => {
		sockets.push(socket);
		socket.on("error", () => {});
		socket.resume();
		serve(socket);
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));

	return `ws://${nextSource()}:${(server.address() as net.AddressInfo).port}`;
};

export const cleanup = async (): Promise<void> => {
	for (const socket of sockets.splice(0)) {
		socket.destroy();
	}
	for (const server of servers.splice(0)) {
		server.close();
	}
	// A node that does not stop is not waited for; its server is closed by force, so the run can end.
	await Promise.all(
		nodes.splice(0).map(async (node) => {
			await Promise.race([node.service.dispose(), sleep(2000)]);
			node.http().closeAllConnections();
		}),
	);
	for (const restore of restoreConstants.reverse()) {
		restore();
	}
	restoreConstants = [];
};
