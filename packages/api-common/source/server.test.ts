import { Enums, Identifiers } from "@mainsail/constants";
import { injectable } from "@mainsail/container";
import { InvalidCriteria } from "@mainsail/exceptions";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { connect } from "net";
import { join } from "path";

import { whitelist } from "./plugins/whitelist";
import { AbstractServer } from "./server";
import { DEFAULT_BATCH_RESPONSE_MAX_SIZE, Processor } from "./rcp/index.js";

@injectable()
class TestServer extends AbstractServer {
	public batchResponseMaxSize: number | undefined;

	protected baseName(): string {
		return "Test";
	}

	protected pluginConfiguration(): any {
		return {
			getOptional: (key: string, defaultValue: unknown) =>
				key === "rpc.batchResponseMaxSize" && this.batchResponseMaxSize !== undefined
					? this.batchResponseMaxSize
					: defaultValue,
			getRequired: (key: string) => {
				if (key === "plugins.socketTimeout") {
					return 5000;
				}
				return undefined;
			},
		};
	}

	protected defaultOptions(): Record<string, unknown> {
		return {};
	}
}

describe<{
	app: Application;
	subject: TestServer;
	logger: any;
}>("AbstractServer", ({ it, beforeAll, afterAll, beforeEach, assert, nock, spy, stub }) => {
	beforeAll(() => nock.restore());
	afterAll(() => nock.activate());

	beforeEach((context) => {
		context.logger = {
			error: () => {},
			info: () => {},
			warn: () => {},
		};

		context.app = new Application();
		context.app.bind(Identifiers.Services.Log.Service).toConstantValue(context.logger);
		context.app.bind(Identifiers.Cryptography.Validator).toConstantValue({
			addSchema: () => {},
			validate: () => ({ error: undefined }),
		});

		context.subject = context.app.resolve(TestServer);
	});

	it("initialize - sets timeouts, app refs, root route and pretty name", async ({ subject }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		assert.is(subject.prettyName, "Test (HTTP)");

		const response = await subject.inject({ method: "GET", url: "/" });
		assert.equal(JSON.parse(response.payload), { data: "Hello World from Test!" });
		assert.is(response.statusCode, 200);
	});

	it("initialize - getRPCProcessor returns a Processor instance", async ({ subject }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		assert.instance(subject.getRPCProcessor(), Processor);
	});

	it("initialize - passes the default batch response max size to the processor", async ({ subject }) => {
		const setBatchResponseMaxSize = spy(Processor.prototype, "setBatchResponseMaxSize");

		await subject.initialize(Enums.Api.ServerType.Http, {});

		setBatchResponseMaxSize.calledWith(DEFAULT_BATCH_RESPONSE_MAX_SIZE);
		setBatchResponseMaxSize.restore();
	});

	it("initialize - passes the configured batch response max size to the processor", async ({ subject }) => {
		const setBatchResponseMaxSize = spy(Processor.prototype, "setBatchResponseMaxSize");
		subject.batchResponseMaxSize = 1000;

		await subject.initialize(Enums.Api.ServerType.Http, {});

		setBatchResponseMaxSize.calledWith(1000);
		setBatchResponseMaxSize.restore();
	});

	it("uri - is defined after boot", async ({ subject }) => {
		await subject.initialize(Enums.Api.ServerType.Http, { host: "127.0.0.1", port: 0 });
		await subject.boot();

		assert.string(subject.uri);
		assert.startsWith(subject.uri, "http://");

		await subject.dispose();
	});

	it("onRequest - refuses a request whose connection was reset without logging an error", async ({
		subject,
		logger,
	}) => {
		const statusCodes: number[] = [];
		const total = 20;

		await subject.initialize(Enums.Api.ServerType.Http, { host: "127.0.0.1", port: 0 });
		await subject.registerPlugins([
			{ options: { trustProxy: false, whitelist: ["*"] }, plugin: whitelist },
			{
				plugin: {
					name: "status-codes",
					register: (server: any) =>
						server.ext("onPreResponse", (request: any, h: any) => {
							statusCodes.push(request.response.output?.statusCode ?? request.response.statusCode);
							return h.continue;
						}),
				},
			},
		] as any);
		await subject.boot();

		const error = spy(logger, "error");
		const port = Number(new URL(subject.uri).port);

		for (let index = 0; index < total; index++) {
			const socket = connect(port, "127.0.0.1", () => {
				socket.write("GET / HTTP/1.1\r\nHost: localhost\r\n\r\n", () => socket.resetAndDestroy());
			});
			socket.on("error", () => {});
		}

		const startedAt = Date.now();
		while (statusCodes.length < total && Date.now() - startedAt < 2000) {
			await new Promise((resolve) => setImmediate(resolve));
		}

		await subject.dispose();

		assert.length(statusCodes, total);
		assert.true(statusCodes.every((statusCode) => statusCode === 403));
		error.neverCalled();
	});

	it("onRequest - refuses a client with an IPv4-compatible IPv6 address without logging an error", async ({
		subject,
		logger,
	}) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});
		await subject.registerPlugins([
			{ options: { trustProxy: false, whitelist: ["127.0.0.1"] }, plugin: whitelist },
		] as any);

		const error = spy(logger, "error");

		const response = await subject.inject({ method: "GET", remoteAddress: "::127.0.0.1", url: "/" });

		assert.is(response.statusCode, 403);
		error.neverCalled();
	});

	it("onRequest - lets a request with a remote address through", async ({ subject }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		const response = await subject.inject({ method: "GET", remoteAddress: "2001:db8::1", url: "/" });

		assert.is(response.statusCode, 200);
	});

	it("onRequest - refuses a request with a content encoding", async ({ subject }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		let handled = 0;
		await subject.route({ handler: () => ({ handled: ++handled }), method: "POST", path: "/payload" });

		for (const encoding of ["gzip", "deflate", "br", "zstd", "GZIP", "identity, gzip", ""]) {
			const response = await subject.inject({
				headers: { "content-encoding": encoding },
				method: "POST",
				payload: {},
				url: "/payload",
			});

			assert.is(response.statusCode, 415);
			assert.is(JSON.parse(response.payload).message, "Encoded payloads are not accepted");
		}

		assert.is(handled, 0);
	});

	it("onRequest - lets a request without a content encoding through", async ({ subject }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		await subject.route({ handler: (request: any) => request.payload, method: "POST", path: "/payload" });

		for (const headers of [{}, { "content-encoding": "identity" }]) {
			const response = await subject.inject({ headers, method: "POST", payload: { a: 1 }, url: "/payload" });

			assert.is(response.statusCode, 200);
			assert.equal(JSON.parse(response.payload), { a: 1 });
		}
	});

	it("onPreHandler - sets content-type to application/json without erroring", async ({ subject }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		await subject.route({
			handler(request: any) {
				return { contentType: request.headers["content-type"] };
			},
			method: "GET",
			path: "/content-type",
		});

		const response = await subject.inject({ method: "GET", url: "/content-type" });
		assert.is(response.statusCode, 200);
		assert.equal(JSON.parse(response.payload), { contentType: "application/json" });
	});

	it("onPreResponse - logs error for generic server error", async ({ subject, logger }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		await subject.route({
			handler() {
				throw new Error("boom");
			},
			method: "GET",
			path: "/server-error",
		});

		const error = spy(logger, "error");

		const response = await subject.inject({ method: "GET", url: "/server-error" });
		assert.is(response.statusCode, 500);
		error.calledOnce();
	});

	it("onPreResponse - converts QueryFailedError to badRequest and logs warn", async ({ subject, logger }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		await subject.route({
			handler() {
				const error = new Error("query failed");
				error.name = "QueryFailedError";
				throw error;
			},
			method: "GET",
			path: "/query-failed",
		});

		const warn = spy(logger, "warn");
		const error = spy(logger, "error");

		const response = await subject.inject({ method: "GET", url: "/query-failed" });
		assert.is(response.statusCode, 400);
		warn.calledOnce();
		error.neverCalled();
	});

	it("onPreResponse - converts database overload to serverUnavailable and logs error", async ({
		subject,
		logger,
	}) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		const errors = {
			"/connection-timeout": new Error("Connection terminated due to connection timeout"),
			"/out-of-shared-memory": Object.assign(new Error("could not resize shared memory segment"), {
				code: "53100",
				name: "QueryFailedError",
			}),
			"/pool-timeout": new Error("timeout exceeded when trying to connect"),
			"/statement-timeout": Object.assign(new Error("canceling statement due to statement timeout"), {
				code: "57014",
				name: "QueryFailedError",
			}),
		};

		for (const [path, error] of Object.entries(errors)) {
			await subject.route({
				handler() {
					throw error;
				},
				method: "GET",
				path,
			});
		}

		const warn = spy(logger, "warn");
		const error = spy(logger, "error");

		for (const path of Object.keys(errors)) {
			const response = await subject.inject({ method: "GET", url: path });
			assert.is(response.statusCode, 503);
			assert.is(response.result.message, "The database is too busy to answer");
		}

		error.calledTimes(4);
		warn.neverCalled();
	});

	it("onPreResponse - converts a DatabaseException to badRequest and logs warn", async ({ subject, logger }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		await subject.route({
			handler() {
				throw new InvalidCriteria("Invalid attribute key 'a'||pg_sleep(5)||'b'");
			},
			method: "GET",
			path: "/invalid-criteria",
		});

		const warn = spy(logger, "warn");
		const error = spy(logger, "error");

		const response = await subject.inject({ method: "GET", url: "/invalid-criteria" });
		assert.is(response.statusCode, 400);
		assert.is(response.result.message, "Invalid attribute key 'a'||pg_sleep(5)||'b'");
		warn.calledOnce();
		error.neverCalled();
	});

	it("logs an error thrown from a request extension exactly once", async ({ subject, logger }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		await subject.registerPlugins([
			{
				name: "throwing-extension",
				register(server: any) {
					server.ext("onPostAuth", () => {
						throw new Error("extension boom");
					});
				},
				version: "1.0.0",
			},
		]);

		const error = spy(logger, "error");

		const response = await subject.inject({ method: "GET", url: "/" });
		assert.is(response.statusCode, 500);
		error.calledOnce();
	});

	it("logs a server error returned from a request extension exactly once", async ({ subject, logger }) => {
		const { internal } = await import("@hapi/boom");

		await subject.initialize(Enums.Api.ServerType.Http, {});

		await subject.registerPlugins([
			{
				name: "boom-extension",
				register(server: any) {
					server.ext("onPostAuth", () => internal("extension internal"));
				},
				version: "1.0.0",
			},
		]);

		const error = spy(logger, "error");

		const response = await subject.inject({ method: "GET", url: "/" });
		assert.is(response.statusCode, 500);
		error.calledOnce();
	});

	it("does not forward request.log app-channel events to the logger", async ({ subject, logger }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		await subject.route({
			handler(request: any) {
				request.log(["error"], new Error("app channel"));
				return { data: "ok" };
			},
			method: "GET",
			path: "/app-log",
		});

		const error = spy(logger, "error");

		const response = await subject.inject({ method: "GET", url: "/app-log" });
		assert.is(response.statusCode, 200);
		error.neverCalled();
	});

	it("logs errors raised while serializing the response body", async ({ subject, logger }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		await subject.route({
			handler() {
				// BigInt cannot be JSON serialized; the failure happens after onPreResponse.
				return { value: 1n };
			},
			method: "GET",
			path: "/marshal-error",
		});

		const error = spy(logger, "error");

		const response = await subject.inject({ method: "GET", url: "/marshal-error" });
		assert.is(response.statusCode, 500);
		error.calledOnce();
		assert.true(
			error.getCallArgs(0)[0].includes("/marshal-error - TypeError: Do not know how to serialize a BigInt"),
		);

		// The dedupe flag lives on the request, so the next failing request logs again.
		await subject.inject({ method: "GET", url: "/marshal-error" });
		error.calledTimes(2);
	});

	it("onPreResponse - falls back to the error message when the error has no stack", async ({ subject, logger }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		await subject.route({
			handler() {
				const error = new Error("no stack here");
				error.stack = undefined;
				throw error;
			},
			method: "GET",
			path: "/no-stack",
		});

		const error = spy(logger, "error");

		const response = await subject.inject({ method: "GET", url: "/no-stack" });
		assert.is(response.statusCode, 500);
		error.calledOnce();
		assert.true((error.getCallArgs(0)[0] as string).includes("/no-stack - no stack here"));
	});

	it("logs request error events carrying non-error values and errors without stacks", async ({ subject, logger }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		const error = spy(logger, "error");
		const internalServer = (subject as any)["server"];

		await internalServer.events.emit({ channel: "error", name: "request" }, [
			{ app: {}, path: "/synthetic" },
			{ error: "plain failure" },
			{},
		]);

		const stackless = new Error("stackless failure");
		stackless.stack = undefined;
		await internalServer.events.emit({ channel: "error", name: "request" }, [
			{ app: {}, path: "/synthetic" },
			{ error: stackless },
			{},
		]);

		error.calledTimes(2);
		assert.true((error.getCallArgs(0)[0] as string).includes("/synthetic - plain failure"));
		assert.true((error.getCallArgs(1)[0] as string).includes("/synthetic - stackless failure"));
	});

	it("onPreResponse - passes through a normal 200 response", async ({ subject, logger }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		const error = spy(logger, "error");
		const warn = spy(logger, "warn");

		const response = await subject.inject({ method: "GET", url: "/" });
		assert.is(response.statusCode, 200);
		error.neverCalled();
		warn.neverCalled();
	});

	it("boot - success logs info and dispose stops and logs info", async ({ subject, logger }) => {
		await subject.initialize(Enums.Api.ServerType.Http, { host: "127.0.0.1", port: 0 });

		const info = spy(logger, "info");

		await subject.boot();
		info.calledOnce();
		assert.true(info.getCallArgs(0)[0].includes("Server started"));

		await subject.dispose();
		info.calledTimes(2);
		assert.true(info.getCallArgs(1)[0].includes("Server stopped"));
	});

	it("boot - failure path terminates the application", async ({ subject, app }) => {
		await subject.initialize(Enums.Api.ServerType.Http, { host: "127.0.0.1", port: 0 });

		const terminate = stub(app, "terminate").resolvedValue(undefined);
		// Force start to fail
		const internalServer = (subject as any)["server"];
		stub(internalServer, "start").rejectedValue(new Error("start failed"));

		await subject.boot();

		terminate.calledOnce();
	});

	it("dispose - failure path terminates the application and rethrows", async ({ subject, app }) => {
		await subject.initialize(Enums.Api.ServerType.Http, { host: "127.0.0.1", port: 0 });

		const error = new Error("stop failed");
		const terminate = stub(app, "terminate").resolvedValue(undefined);
		const internalServer = (subject as any)["server"];
		stub(internalServer, "stop").rejectedValue(error);

		await assert.rejects(() => subject.dispose(), "stop failed");

		terminate.calledOnce();
		terminate.calledWith(`Failed to stop ${(subject as any)["prettyName"]} Server!`, error);
	});

	it("registerPlugins - registers a plugin", async ({ subject }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		let registered = false;
		await subject.registerPlugins([
			{
				name: "test-plugin",
				register: () => {
					registered = true;
				},
				version: "1.0.0",
			},
		]);

		assert.true(registered);
	});

	it("registerHandlers - registers a handler plugin", async ({ subject }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		let registered = false;
		await subject.registerHandlers({
			plugin: {
				name: "handler-plugin",
				register: () => {
					registered = true;
				},
				version: "1.0.0",
			},
		});

		assert.true(registered);
	});

	it("route + getRoute - finds a registered route and returns undefined otherwise", async ({ subject }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		await subject.route({
			handler() {
				return "ok";
			},
			method: "GET",
			path: "/foo",
		});

		const found = subject.getRoute("GET", "/foo");
		assert.defined(found);
		assert.is(found!.path, "/foo");

		assert.undefined(subject.getRoute("GET", "/does-not-exist"));
	});

	it("inject - works against the root route", async ({ subject }) => {
		await subject.initialize(Enums.Api.ServerType.Http, {});

		const response = await subject.inject({ method: "GET", url: "/" });
		assert.is(response.statusCode, 200);
	});

	it("getServerOptions - reads tls key/cert from files when tls provided", async ({ subject }) => {
		const dir = mkdtempSync(join(tmpdir(), "api-common-tls-"));
		const keyPath = join(dir, "key.pem");
		const certPath = join(dir, "cert.pem");

		// Generate a real self-signed key/cert so Hapi can create the TLS listener.
		const { execSync } = await import("child_process");
		execSync(
			`openssl req -x509 -newkey rsa:2048 -keyout "${keyPath}" -out "${certPath}" -days 1 -nodes -subj "/CN=localhost"`,
			{ stdio: "ignore" },
		);

		await subject.initialize(Enums.Api.ServerType.Https, {
			host: "127.0.0.1",
			port: 0,
			tls: { cert: certPath, key: keyPath },
		});

		assert.is(subject.prettyName, "Test (HTTPS)");

		const response = await subject.inject({ method: "GET", url: "/" });
		assert.is(response.statusCode, 200);
	});
});
