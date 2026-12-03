import { describe } from "@mainsail/test-runner";
import { Enums } from "@mainsail/constants";

import { constants } from "../constants.js";
import { RequestTable } from "./request-table.js";

// A request as the connection opens it: the id first, then the entry.
const open = (table: RequestTable, timeout?: number) => {
	const id = table.reserve();

	return { id, response: table.open(id, timeout) };
};

// Only the timers are faked: the look at the sockets that follows an expired timer is left to the real loop.
describe<{
	table: RequestTable;
}>("RequestTable", ({ it, assert, beforeEach, clock }) => {
	beforeEach((context) => {
		context.table = new RequestTable();
	});

	it("should settle a request with its response", async ({ table }) => {
		const { id, response } = open(table);

		assert.true(table.onResponse({ id, payload: Buffer.from("ok"), statusCode: 200, type: "response" }));
		assert.equal((await response).statusCode, 200);
		assert.equal(table.size, 0);
	});

	it("should ignore a response nobody waits for", ({ table }) => {
		assert.false(table.onResponse({ id: 42, payload: Buffer.alloc(0), statusCode: 200, type: "response" }));
	});

	it("should time out after the default timeout", async ({ table }) => {
		const fakeTimers = clock({ toFake: ["setTimeout", "clearTimeout"] });
		const { response } = open(table);
		const settled = response.catch((error) => error);

		fakeTimers.tick(constants.REQUEST_TIMEOUT);

		const error = await settled;
		assert.equal(error.reason, Enums.P2P.CloseReason.RequestTimeout);
		assert.equal(table.size, 0);
	});

	it("should time out after the timeout given for the request", async ({ table }) => {
		const fakeTimers = clock({ toFake: ["setTimeout", "clearTimeout"] });
		const { id, response } = open(table, constants.REQUEST_TIMEOUT * 3);
		const settled = response.catch((error) => error);

		fakeTimers.tick(constants.REQUEST_TIMEOUT * 3 - 1);
		assert.equal(table.size, 1);

		fakeTimers.tick(1);
		const error = await settled;
		assert.equal(error.message, `Request ${id} timed out after ${constants.REQUEST_TIMEOUT * 3} ms`);
	});

	it("should settle a request whose response is read only after its timer ran, as after a stall of the loop", async ({
		table,
	}) => {
		const fakeTimers = clock({ toFake: ["setTimeout", "clearTimeout"] });
		const { id, response } = open(table);

		fakeTimers.tick(constants.REQUEST_TIMEOUT);
		assert.true(table.onResponse({ id, payload: Buffer.from("ok"), statusCode: 200, type: "response" }));

		assert.equal((await response).statusCode, 200);
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(table.size, 0);
	});

	it("should not fail a request that was aborted right after its timer ran", async ({ table }) => {
		const fakeTimers = clock({ toFake: ["setTimeout", "clearTimeout"] });
		const settled = open(table).response.catch((error) => error);

		fakeTimers.tick(constants.REQUEST_TIMEOUT);
		table.abort(new Error("closed") as any);
		await new Promise((resolve) => setImmediate(resolve));

		assert.equal((await settled).message, "closed");
	});

	it("should number the requests in the order they are reserved, whether they are opened or not", ({ table }) => {
		const first = table.reserve();
		const second = table.reserve();

		assert.equal(second, first + 1);
		assert.equal(table.size, 0);
	});

	it("should fail everything still open on abort", async ({ table }) => {
		const first = open(table).response.catch((error) => error);
		const second = open(table).response.catch((error) => error);

		table.abort(new Error("closed") as any);

		assert.equal((await first).message, "closed");
		assert.equal((await second).message, "closed");
		assert.equal(table.size, 0);
	});
});
