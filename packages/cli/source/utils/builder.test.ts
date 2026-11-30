import { Application } from "@mainsail/kernel";

import { describe } from "@mainsail/test-runner";
import { Builder } from "./builder";

describe("buildApplication", ({ it, stub }) => {
	it("should build an application instance and call bootstrap and boot", async () => {
		const spyBootstrap = stub(Application.prototype, "bootstrap");
		const spyBoot = stub(Application.prototype, "boot");

		await Builder.buildApplication({});

		spyBootstrap.calledOnce();
		spyBoot.calledOnce();
	});

	it("should build an application instance and not call bootstrap or boot", async () => {
		const spyBootstrap = stub(Application.prototype, "bootstrap");
		const spyBoot = stub(Application.prototype, "boot");

		await Builder.buildApplication();

		spyBootstrap.neverCalled();
		spyBoot.neverCalled();
	});
});
