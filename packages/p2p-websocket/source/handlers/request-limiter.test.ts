import { describe } from "@mainsail/test-runner";

import { constants } from "../constants.js";
import { RequestLimiter } from "./request-limiter.js";

const limits = { maxConcurrentRequests: 2, maxQueuedRequests: 1 };

// "raw" has no route: only the connection's limit applies to it.
const limitsFor = (path: string) => (path === "raw" ? undefined : limits);

describe<{
	limiter: RequestLimiter;
}>("RequestLimiter", ({ it, assert, beforeEach }) => {
	beforeEach((context) => {
		context.limiter = new RequestLimiter(limitsFor);
	});

	it("should let a peer have up to maxConcurrentRequests requests in flight on a route and refuse the next", ({
		limiter,
	}) => {
		limiter.acquire("echo");
		limiter.acquire("echo");

		assert.throws(() => limiter.acquire("echo"), "More than 2 echo requests in flight");

		// Another route has its own count.
		limiter.acquire("other");
	});

	it("should free the slot of a request that is released", ({ limiter }) => {
		limiter.acquire("echo");
		limiter.acquire("echo");
		limiter.release("echo");

		limiter.acquire("echo");

		assert.throws(() => limiter.acquire("echo"), "More than 2 echo requests in flight");
	});

	it("should hold a route to its limit again after all its requests were released", ({ limiter }) => {
		limiter.acquire("echo");
		limiter.release("echo");

		limiter.acquire("echo");
		limiter.acquire("echo");

		assert.throws(() => limiter.acquire("echo"), "More than 2 echo requests in flight");
	});

	it("should hold a path without a route to the connection's limit only", ({ limiter }) => {
		for (let index = 0; index < constants.MAX_REQUESTS_IN_FLIGHT; index++) {
			limiter.acquire("raw");
		}

		assert.throws(() => limiter.acquire("raw"), `More than ${constants.MAX_REQUESTS_IN_FLIGHT} requests in flight`);
	});

	it("should refuse a request beyond the connection's limit whatever its route", ({ limiter }) => {
		for (let index = 0; index < constants.MAX_REQUESTS_IN_FLIGHT; index++) {
			limiter.acquire("raw");
		}

		assert.throws(
			() => limiter.acquire("echo"),
			`More than ${constants.MAX_REQUESTS_IN_FLIGHT} requests in flight`,
		);

		limiter.release("raw");
		limiter.acquire("echo");
	});
});
