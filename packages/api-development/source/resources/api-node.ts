import type { Contracts } from "@mainsail/contracts";

import { injectable } from "@mainsail/container";

// What the directory holds of an API node, as the public API shows it.
@injectable()
export class ApiNodeResource implements Contracts.Api.Resource {
	public raw(resource: Contracts.P2PApiNodes.ApiNode): object {
		return resource;
	}

	public transform(resource: Contracts.P2PApiNodes.ApiNode): object {
		return {
			height: resource.height,
			latency: resource.latency,
			url: resource.url,
			version: resource.version,
		};
	}
}
