import { describe } from "@mainsail/test-runner";

import { ResponseQueue } from "./response-queue.js";

describe<{
	queue: ResponseQueue;
	// What the socket was handed, and the confirmations of its writes that are still outstanding.
	sent: string[];
	written: (() => void)[];
	events: string[];
}>("ResponseQueue", ({ it, assert, beforeEach }) => {
	beforeEach((context) => {
		context.sent = [];
		context.written = [];
		context.events = [];
		context.queue = new ResponseQueue((frame, written) => {
			context.sent.push(frame.toString());
			context.written.push(written);
		});
	});

	it("should hand the socket a response at once while it has none", ({ queue, sent, events }) => {
		queue.push(Buffer.from("a"), () => events.push("a handed over"));

		assert.equal(sent, ["a"]);
		assert.equal(events, ["a handed over"]);
	});

	it("should keep the next response until the socket has written the one it has", ({
		queue,
		sent,
		written,
		events,
	}) => {
		queue.push(Buffer.from("a"), () => events.push("a handed over"));
		queue.push(Buffer.from("b"), () => events.push("b handed over"));
		queue.push(Buffer.from("c"), () => events.push("c handed over"));

		assert.equal(sent, ["a"]);
		assert.equal(events, ["a handed over"]);

		written.shift()!();
		assert.equal(sent, ["a", "b"]);
		assert.equal(events, ["a handed over", "b handed over"]);

		written.shift()!();
		assert.equal(sent, ["a", "b", "c"]);
		assert.equal(events, ["a handed over", "b handed over", "c handed over"]);
	});

	it("should hand a response over at once again after the socket has written everything", ({
		queue,
		sent,
		written,
	}) => {
		queue.push(Buffer.from("a"), () => {});
		written.shift()!();

		queue.push(Buffer.from("b"), () => {});

		assert.equal(sent, ["a", "b"]);
	});

	it("should tell of the hand-over before the socket gets the response", ({ events }) => {
		const queue = new ResponseQueue(() => events.push("socket"));

		queue.push(Buffer.from("a"), () => events.push("handed over"));

		assert.equal(events, ["handed over", "socket"]);
	});

	it("should work through what is waiting when the socket confirms a write while taking it", ({ events }) => {
		const queue = new ResponseQueue((frame, written) => {
			events.push(frame.toString());
			written();
		});

		queue.push(Buffer.from("a"), () => {});
		queue.push(Buffer.from("b"), () => {});

		assert.equal(events, ["a", "b"]);
	});

	it("#abort - should drop what is waiting and tell nobody", ({ queue, sent, written, events }) => {
		queue.push(Buffer.from("a"), () => events.push("a handed over"));
		queue.push(Buffer.from("b"), () => events.push("b handed over"));

		queue.abort();
		written.shift()!();

		assert.equal(sent, ["a"]);
		assert.equal(events, ["a handed over"]);
	});
});
