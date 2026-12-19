import { Server } from "@hapi/hapi";
import { describe } from "@mainsail/test-runner";
import net from "node:net";

import { uploadTimeout } from "./upload-timeout";

const makeServer = async () => {
	const server = new Server({ host: "127.0.0.1", port: 0 });
	const pending: Array<() => void> = [];
	const seen = { arrived: 0, started: 0 };
	const hold = () => {
		seen.started++;

		return new Promise((resolve) => pending.push(() => resolve("ok")));
	};

	server.route({ handler: () => "ok", method: "GET", path: "/" });
	server.route({ handler: hold, method: "POST", options: { payload: { timeout: 100 } }, path: "/timed" });
	server.route({
		handler: () => "ok",
		method: "POST",
		options: { payload: { maxBytes: 1, timeout: 100 } },
		path: "/small",
	});
	server.route({ handler: () => "ok", method: "POST", options: { payload: { timeout: false } }, path: "/untimed" });

	server.ext("onRequest", (request, h) => {
		seen.arrived++;

		return h.continue;
	});

	await server.register(uploadTimeout);

	const waitFor = async (condition: () => boolean) => {
		const startedAt = Date.now();

		while (!condition()) {
			if (Date.now() - startedAt > 1000) {
				throw new Error("Condition was not met in time");
			}

			await new Promise((resolve) => setImmediate(resolve));
		}
	};

	const releaseAll = () => {
		for (const resolve of pending.splice(0)) {
			resolve();
		}
	};

	return { releaseAll, seen, server, waitFor };
};

const startUpload = (server: Server, path: string): net.Socket => {
	const socket = net.connect(Number(server.info.port), "127.0.0.1");
	socket.on("error", () => {});
	socket.write(
		`POST ${path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n`,
	);

	return socket;
};

describe("uploadTimeout", ({ it, beforeAll, afterAll, assert, clock, nock }) => {
	beforeAll(() => nock.restore());
	afterAll(() => nock.activate());

	it("should expose name, version and once", () => {
		assert.is(uploadTimeout.name, "upload-timeout");
		assert.is(uploadTimeout.version, "1.0.0");
		assert.true(uploadTimeout.once);
	});

	it("should close an upload that misses the payload timeout", async () => {
		const { server } = await makeServer();
		await server.start();

		const socket = startUpload(server, "/timed");
		const trickle = setInterval(() => socket.write(" "), 20);
		const closed = new Promise<boolean>((resolve) => {
			socket.once("close", () => resolve(true));
			setTimeout(() => resolve(false), 1000);
		});

		try {
			assert.true(await closed);
		} finally {
			clearInterval(trickle);
			socket.destroy();
			await server.stop();
		}
	});

	it("should stop the timeout of an upload that arrived", async () => {
		const { releaseAll, seen, server, waitFor } = await makeServer();
		const timers = clock({ toFake: ["setTimeout", "clearTimeout"] });

		const running = server.inject({ method: "POST", payload: {}, url: "/timed" });
		await waitFor(() => seen.started === 1);

		assert.is(timers.countTimers(), 0);

		releaseAll();

		assert.is((await running).statusCode, 200);
		assert.is(timers.countTimers(), 0);
	});

	it("should stop the timeout of a request that is answered before its payload arrived", async () => {
		const { server } = await makeServer();
		const timers = clock({ toFake: ["setTimeout", "clearTimeout"] });

		const response = await server.inject({ method: "POST", payload: { a: 1 }, url: "/small" });

		assert.is(response.statusCode, 413);
		assert.is(timers.countTimers(), 0);
	});

	it("should not close an upload on a route without a payload timeout", async () => {
		const { seen, server, waitFor } = await makeServer();
		await server.start();

		const timers = clock({ toFake: ["setTimeout", "clearTimeout"] });
		const socket = startUpload(server, "/untimed");

		try {
			await waitFor(() => seen.arrived === 1);
			await new Promise((resolve) => setImmediate(resolve));

			assert.is(timers.countTimers(), 0);
			assert.false(socket.destroyed);
		} finally {
			socket.destroy();
			await server.stop();
		}
	});

	it("should leave a request without a payload alone", async () => {
		const { server } = await makeServer();

		assert.is((await server.inject("/")).statusCode, 200);
	});
});
