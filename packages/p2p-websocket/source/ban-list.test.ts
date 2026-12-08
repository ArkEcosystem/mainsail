import { Enums, Identifiers } from "@mainsail/constants";
import { Application } from "@mainsail/kernel";
import { describe } from "@mainsail/test-runner";

import { BanList } from "./ban-list.js";

describe<{
	app: Application;
	banList: BanList;
	configuration: { getRequired: (key: string) => number };
}>("BanList", ({ it, assert, beforeEach, clock }) => {
	beforeEach((context) => {
		context.configuration = { getRequired: () => 1 };

		context.app = new Application();
		context.app
			.bind(Identifiers.ServiceProvider.Configuration)
			.toConstantValue(context.configuration)
			.whenTagged("plugin", "p2p-websocket");

		context.banList = context.app.resolve(BanList);
	});

	it("should refuse a banned address until the ban expires", ({ banList }) => {
		const fakeTimers = clock({ now: 1_000_000, toFake: ["Date"] });

		banList.ban("1.1.1.1");

		assert.equal(banList.verify("1.1.1.1"), Enums.P2P.CloseReason.Banned);
		assert.undefined(banList.verify("2.2.2.2"));

		fakeTimers.tick(60_000);
		assert.undefined(banList.verify("1.1.1.1"));
		assert.false(banList.isBanned("1.1.1.1"));
	});

	it("should ban for the minutes set for the transport", ({ banList, configuration }) => {
		clock({ now: 1_000_000, toFake: ["Date"] });
		const keys: string[] = [];
		configuration.getRequired = (key) => {
			keys.push(key);

			return 3;
		};

		banList.ban("1.1.1.1");

		assert.equal(keys, ["server.banTime"]);
		assert.equal(banList.all(), [{ ip: "1.1.1.1", until: 1_000_000 + 3 * 60_000 }]);
	});

	it("should ban nobody while the ban time is 0", ({ banList, configuration }) => {
		configuration.getRequired = () => 0;

		banList.ban("1.1.1.1");

		assert.false(banList.isBanned("1.1.1.1"));
		assert.equal(banList.all(), []);
	});

	it("should drop expired bans when banning or listing, not only when their address is looked up", ({ banList }) => {
		const fakeTimers = clock({ now: 1_000_000, toFake: ["Date"] });

		banList.ban("1.1.1.1");
		fakeTimers.tick(30_000);
		banList.ban("2.2.2.2");
		fakeTimers.tick(30_000);

		assert.equal(banList.all(), [{ ip: "2.2.2.2", until: 1_000_000 + 90_000 }]);

		banList.ban("3.3.3.3");
		fakeTimers.tick(60_000);
		banList.ban("4.4.4.4");

		assert.equal(banList.all(), [{ ip: "4.4.4.4", until: 1_000_000 + 180_000 }]);
	});

	it("should forget an address on unban", ({ banList }) => {
		banList.ban("1.1.1.1");
		banList.unban("1.1.1.1");

		assert.undefined(banList.verify("1.1.1.1"));
	});
});
