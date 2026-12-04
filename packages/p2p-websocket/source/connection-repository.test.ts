import type { Contracts } from "@mainsail/contracts";

import { Enums } from "@mainsail/constants";
import { describe } from "@mainsail/test-runner";

import { ConnectionRepository } from "./connection-repository.js";

const makeConnection = (remoteAddress: string): Contracts.P2PWebSocket.Connection =>
	({ remoteAddress }) as Contracts.P2PWebSocket.Connection;

describe<{
	repository: ConnectionRepository;
}>("ConnectionRepository", ({ it, assert, beforeEach }) => {
	beforeEach((context) => {
		context.repository = new ConnectionRepository();
	});

	it("should keep the connections by their remote address", ({ repository }) => {
		const first = makeConnection("178.165.55.1");
		const second = makeConnection("178.165.55.2");

		repository.add(first);
		repository.add(second);

		assert.equal(repository.size, 2);
		assert.true(repository.has("178.165.55.1"));
		assert.false(repository.has("178.165.55.3"));
		assert.is(repository.get("178.165.55.2"), second);
		assert.undefined(repository.get("178.165.55.3"));
		assert.equal(repository.all(), [first, second]);
	});

	it("should remove a connection", ({ repository }) => {
		const connection = makeConnection("178.165.55.1");
		repository.add(connection);

		repository.remove(connection);

		assert.equal(repository.size, 0);
		assert.false(repository.has("178.165.55.1"));
	});

	it("should not remove the connection that replaced the one being removed", ({ repository }) => {
		const stale = makeConnection("178.165.55.1");
		const current = makeConnection("178.165.55.1");
		repository.add(stale);
		repository.add(current);

		repository.remove(stale);

		assert.is(repository.get("178.165.55.1"), current);
	});

	it("#verify - should refuse an address it already holds a connection for", ({ repository }) => {
		repository.add(makeConnection("178.165.55.1"));

		assert.equal(repository.verify("178.165.55.1"), Enums.P2P.CloseReason.DuplicatePeer);
		assert.undefined(repository.verify("178.165.55.2"));
	});
});
