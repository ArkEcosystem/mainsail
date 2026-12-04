import type { Validator } from "@mainsail/validation";

import { describe } from "@mainsail/test-runner";

import { headers, makeValidator, requestError, responseError } from "../../test/helpers/schemas.js";

describe<{
	validator: Validator;
}>("postMessage schema", ({ it, assert, beforeEach }) => {
	const message = Buffer.from("message");

	beforeEach((context) => {
		context.validator = makeValidator();
	});

	it("request - should accept what the codec hands over", ({ validator }) => {
		assert.undefined(requestError(validator, "postMessage", { headers, message }));
	});

	it("request - should not accept a request without the header", ({ validator }) => {
		assert.string(requestError(validator, "postMessage", { message }));
	});

	it("response - should accept what the codec hands over", ({ validator }) => {
		assert.undefined(responseError(validator, "postMessage", { headers }));
	});

	it("response - should not accept a response without the header", ({ validator }) => {
		assert.string(responseError(validator, "postMessage", {}));
	});
});
