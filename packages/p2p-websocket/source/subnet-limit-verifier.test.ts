import { Enums, Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { SubnetLimitVerifier } from "./subnet-limit-verifier.js";

type FakeConnection = { remoteAddress: string; direction: Enums.P2P.Direction; state: Enums.P2P.ConnectionState };

describe<{
	app: Application;
	verifier: SubnetLimitVerifier;
	connections: FakeConnection[];
}>("SubnetLimitVerifier", ({ it, assert, beforeEach }) => {
	const LIMIT = 3;

	const connection = (
		remoteAddress: string,
		direction = Enums.P2P.Direction.Inbound,
		state = Enums.P2P.ConnectionState.Open,
	): FakeConnection => ({ direction, remoteAddress, state });

	beforeEach((context) => {
		context.connections = [];

		context.app = new Application();
		context.app
			.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue({ getRequired: () => LIMIT })
			.whenTagged("plugin", "p2p-websocket");
		context.app
			.bind(Identifiers.P2P.WebSocket.Connection.Repository)
			.toConstantValue({ all: () => context.connections });
		context.app.bind(Identifiers.P2P.WebSocket.Logger).toConstantValue({ debug: () => {} });

		context.verifier = context.app.resolve(SubnetLimitVerifier);
	});

	it("should pass an address while its subnet is below the limit", ({ verifier, connections }) => {
		connections.push(connection("178.165.55.1"), connection("178.165.55.2"));

		assert.undefined(verifier.verify("178.165.55.3", Enums.P2P.Direction.Inbound));
	});

	it("should reject an address once its subnet is at the limit", ({ verifier, connections }) => {
		connections.push(connection("178.165.55.1"), connection("178.165.55.2"), connection("178.165.55.3"));

		assert.equal(verifier.verify("178.165.55.4", Enums.P2P.Direction.Inbound), Enums.P2P.CloseReason.Full);
	});

	it("should count the connections of every state", ({ verifier, connections }) => {
		// A socket still in its handshake counts: sockets from one subnet opened side by side would
		// otherwise all be let in before any of them is a peer.
		connections.push(
			connection("178.165.55.1", Enums.P2P.Direction.Inbound, Enums.P2P.ConnectionState.Handshaking),
			connection("178.165.55.2", Enums.P2P.Direction.Inbound, Enums.P2P.ConnectionState.Open),
			connection("178.165.55.3", Enums.P2P.Direction.Inbound, Enums.P2P.ConnectionState.Closing),
		);

		assert.equal(verifier.verify("178.165.55.4", Enums.P2P.Direction.Inbound), Enums.P2P.CloseReason.Full);
	});

	it("should count each direction by itself", ({ verifier, connections }) => {
		connections.push(
			connection("178.165.55.1", Enums.P2P.Direction.Inbound, Enums.P2P.ConnectionState.Handshaking),
			connection("178.165.55.2", Enums.P2P.Direction.Inbound, Enums.P2P.ConnectionState.Handshaking),
			connection("178.165.55.3", Enums.P2P.Direction.Inbound, Enums.P2P.ConnectionState.Handshaking),
		);

		assert.equal(verifier.verify("178.165.55.4", Enums.P2P.Direction.Inbound), Enums.P2P.CloseReason.Full);
		assert.undefined(verifier.verify("178.165.55.4", Enums.P2P.Direction.Outbound));

		connections.push(
			connection("178.165.55.4", Enums.P2P.Direction.Outbound),
			connection("178.165.55.5", Enums.P2P.Direction.Outbound),
			connection("178.165.55.6", Enums.P2P.Direction.Outbound),
		);

		assert.equal(verifier.verify("178.165.55.7", Enums.P2P.Direction.Outbound), Enums.P2P.CloseReason.Full);
	});

	it("should count each /24 subnet by itself", ({ verifier, connections }) => {
		connections.push(
			connection("178.165.55.1"),
			connection("178.165.55.2"),
			connection("178.165.55.3"),
			connection("178.165.56.1"),
			connection("178.16.55.1"),
		);

		assert.undefined(verifier.verify("178.165.56.2", Enums.P2P.Direction.Inbound));
		assert.undefined(verifier.verify("178.165.5.5", Enums.P2P.Direction.Inbound));
		assert.undefined(verifier.verify("17.81.65.55", Enums.P2P.Direction.Inbound));
		assert.equal(verifier.verify("178.165.55.200", Enums.P2P.Direction.Inbound), Enums.P2P.CloseReason.Full);
	});

	it("should let no more sockets of a subnet in than the limit, however fast they arrive", ({
		verifier,
		connections,
	}) => {
		// As the listener does: verify, then register the connection, before any handshake has run.
		const accepted: string[] = [];
		for (let host = 1; host <= 10; host++) {
			const ip = `178.165.55.${host}`;

			if (verifier.verify(ip, Enums.P2P.Direction.Inbound) === undefined) {
				connections.push(connection(ip, Enums.P2P.Direction.Inbound, Enums.P2P.ConnectionState.Handshaking));
				accepted.push(ip);
			}
		}

		assert.equal(accepted, ["178.165.55.1", "178.165.55.2", "178.165.55.3"]);
	});

	it("should not limit an IPv6 address, nor count one", ({ verifier, connections }) => {
		connections.push(connection("2001:db8::1"), connection("2001:db8::2"), connection("2001:db8::3"));

		assert.undefined(verifier.verify("2001:db8::4", Enums.P2P.Direction.Inbound));
		assert.undefined(verifier.verify("178.165.55.1", Enums.P2P.Direction.Inbound));
	});

	it("should pass an exempt address although its subnet is at the limit, and still count its connection", ({
		app,
		connections,
	}) => {
		app.bind(Identifiers.P2P.WebSocket.Connection.SubnetLimitExemption).toConstantValue({
			isExempt: (ip: string) => ip === "178.165.55.4",
		});
		const verifier = app.resolve(SubnetLimitVerifier);

		connections.push(connection("178.165.55.1"), connection("178.165.55.2"), connection("178.165.55.3"));
		assert.undefined(verifier.verify("178.165.55.4", Enums.P2P.Direction.Inbound));
		assert.equal(verifier.verify("178.165.55.5", Enums.P2P.Direction.Inbound), Enums.P2P.CloseReason.Full);

		// Two of the three have left, the exempt one is connected: with it the subnet holds two.
		connections.splice(0, 2);
		connections.push(connection("178.165.55.4"));
		assert.undefined(verifier.verify("178.165.55.5", Enums.P2P.Direction.Inbound));

		connections.push(connection("178.165.55.5"));
		assert.equal(verifier.verify("178.165.55.6", Enums.P2P.Direction.Inbound), Enums.P2P.CloseReason.Full);
	});

	it("should work without anybody naming exempt addresses", ({ verifier, connections }) => {
		connections.push(connection("178.165.55.1"), connection("178.165.55.2"), connection("178.165.55.3"));

		assert.equal(verifier.verify("178.165.55.4", Enums.P2P.Direction.Inbound), Enums.P2P.CloseReason.Full);
	});
});
