import { Enums, Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { InboundBanList } from "./inbound-ban-list.js";

describe<{
	app: Application;
	inboundBanList: InboundBanList;
	configuration: { getRequired: (key: string) => number };
}>("InboundBanList", ({ it, assert, beforeEach, clock }) => {
	beforeEach((context) => {
		context.configuration = { getRequired: () => 1 };

		context.app = new Application();
		context.app
			.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue(context.configuration)
			.whenTagged("plugin", "p2p-websocket");

		context.inboundBanList = context.app.resolve(InboundBanList);
	});

	it("should refuse the sockets of a banned address for the configured minutes", ({ inboundBanList }) => {
		const fakeTimers = clock({ now: 1_000_000, toFake: ["Date"] });

		inboundBanList.ban("1.1.1.1");

		assert.equal(inboundBanList.verify("1.1.1.1", Enums.P2P.Direction.Inbound), Enums.P2P.CloseReason.Banned);
		assert.undefined(inboundBanList.verify("2.2.2.2", Enums.P2P.Direction.Inbound));

		fakeTimers.tick(59_999);
		assert.equal(inboundBanList.verify("1.1.1.1", Enums.P2P.Direction.Inbound), Enums.P2P.CloseReason.Banned);

		fakeTimers.tick(1);
		assert.undefined(inboundBanList.verify("1.1.1.1", Enums.P2P.Direction.Inbound));
	});

	it("should read the ban time from the settings of the transport", ({ inboundBanList, configuration }) => {
		const fakeTimers = clock({ now: 1_000_000, toFake: ["Date"] });
		const keys: string[] = [];
		configuration.getRequired = (key) => {
			keys.push(key);

			return 3;
		};

		inboundBanList.ban("1.1.1.1");
		fakeTimers.tick(3 * 60_000 - 1);

		assert.equal(keys, ["server.inboundBanTime"]);
		assert.equal(inboundBanList.verify("1.1.1.1", Enums.P2P.Direction.Inbound), Enums.P2P.CloseReason.Banned);
	});

	it("should ban nobody while the ban time is 0", ({ inboundBanList, configuration }) => {
		configuration.getRequired = () => 0;

		inboundBanList.ban("1.1.1.1");

		assert.undefined(inboundBanList.verify("1.1.1.1", Enums.P2P.Direction.Inbound));
	});

	it("should leave our own dial to a banned address alone", ({ inboundBanList }) => {
		inboundBanList.ban("1.1.1.1");

		assert.undefined(inboundBanList.verify("1.1.1.1", Enums.P2P.Direction.Outbound));
	});

	it("should keep a ban that has not expired when another address is banned", ({ inboundBanList }) => {
		const fakeTimers = clock({ now: 1_000_000, toFake: ["Date"] });

		inboundBanList.ban("1.1.1.1");
		fakeTimers.tick(30_000);
		inboundBanList.ban("2.2.2.2");
		fakeTimers.tick(30_000);
		inboundBanList.ban("3.3.3.3");

		assert.undefined(inboundBanList.verify("1.1.1.1", Enums.P2P.Direction.Inbound));
		assert.equal(inboundBanList.verify("2.2.2.2", Enums.P2P.Direction.Inbound), Enums.P2P.CloseReason.Banned);
		assert.equal(inboundBanList.verify("3.3.3.3", Enums.P2P.Direction.Inbound), Enums.P2P.CloseReason.Banned);
	});
});
