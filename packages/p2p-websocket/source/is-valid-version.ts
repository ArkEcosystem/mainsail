import type { Contracts } from "@mainsail/contracts";

import { Identifiers } from "@mainsail/constants";
import semver from "semver";

// @TODO review the implementation
export const isValidVersion = (app: Contracts.Kernel.Application, version: string): boolean => {
	if (!version) {
		return false;
	}

	// semver also reads a version with white space around it. The version is kept as the peer sent it
	// and shown in logs and to the API, so such a one is not a version.
	if (!semver.valid(version) || version !== version.trim()) {
		return false;
	}

	const cryptoConfiguration: Contracts.Crypto.Configuration = app.get(Identifiers.Cryptography.Configuration);

	let minimumVersions: string[];
	const milestones = cryptoConfiguration.getMilestone();

	const { p2p } = milestones;

	if (p2p && Array.isArray(p2p.minimumVersions) && p2p.minimumVersions.length > 0) {
		minimumVersions = p2p.minimumVersions;
	} else {
		const configuration = app.getTagged<Contracts.Kernel.PluginConfiguration>(
			Identifiers.ServiceProvider.Configuration,
			"plugin",
			"p2p-websocket",
		);
		minimumVersions = configuration.getOptional<string[]>("minimumVersions", []);
	}

	const includePrerelease: boolean = cryptoConfiguration.getNetwork().name !== "mainnet";
	return minimumVersions.some((minimumVersion: string) =>
		semver.satisfies(version, minimumVersion, { includePrerelease }),
	);
};
