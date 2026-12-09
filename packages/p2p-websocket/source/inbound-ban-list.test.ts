import { Enums } from "@mainsail/constants";
import { describe } from "@mainsail/test-runner";

import { constants } from "./constants.js";
import { InboundBanList } from "./inbound-ban-list.js";

describe<{
	inboundBanList: InboundBanList;
}>("InboundBanList", ({ it, assert, beforeEach, clock }) => {
	beforeEach((context) => {
		context.inboundBanList = new InboundBanList();
	});

	it("should refuse the sockets of a banned address until the ban expires", ({ inboundBanList }) => {
		const fakeTimers = clock({ now: 1_000_000, toFake: ["Date"] });

		inboundBanList.ban("1.1.1.1");

		assert.equal(inboundBanList.verify("1.1.1.1", Enums.P2P.Direction.Inbound), Enums.P2P.CloseReason.Banned);
		assert.undefined(inboundBanList.verify("2.2.2.2", Enums.P2P.Direction.Inbound));

		fakeTimers.tick(constants.INBOUND_BAN_TIME - 1);
		assert.equal(inboundBanList.verify("1.1.1.1", Enums.P2P.Direction.Inbound), Enums.P2P.CloseReason.Banned);

		fakeTimers.tick(1);
		assert.undefined(inboundBanList.verify("1.1.1.1", Enums.P2P.Direction.Inbound));
	});

	it("should leave our own dial to a banned address alone", ({ inboundBanList }) => {
		inboundBanList.ban("1.1.1.1");

		assert.undefined(inboundBanList.verify("1.1.1.1", Enums.P2P.Direction.Outbound));
	});

	it("should keep a ban that has not expired when another address is banned", ({ inboundBanList }) => {
		const fakeTimers = clock({ now: 1_000_000, toFake: ["Date"] });

		inboundBanList.ban("1.1.1.1");
		fakeTimers.tick(1000);
		inboundBanList.ban("2.2.2.2");
		fakeTimers.tick(constants.INBOUND_BAN_TIME - 1000);
		inboundBanList.ban("3.3.3.3");

		assert.undefined(inboundBanList.verify("1.1.1.1", Enums.P2P.Direction.Inbound));
		assert.equal(inboundBanList.verify("2.2.2.2", Enums.P2P.Direction.Inbound), Enums.P2P.CloseReason.Banned);
		assert.equal(inboundBanList.verify("3.3.3.3", Enums.P2P.Direction.Inbound), Enums.P2P.CloseReason.Banned);
	});
});
