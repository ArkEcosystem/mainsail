import { EnvironmentVariables } from "@mainsail/constants";
import { Environment } from "@mainsail/kernel";

export const defaults = {
	// Addresses we never connect with; `*` stands for any run of characters, as in "178.165.*".
	blacklist: [],
	logger: {
		// Transport-level logging (connections accepted, rejected and closed). Off unless debugging.
		enabled: Environment.isTrue(EnvironmentVariables.MAINSAIL_P2P_WEBSOCKET_LOGGER_ENABLED),
	},
	// Versions of the node software we connect with, as semver ranges; a milestone may name its own
	// (`p2p.minimumVersions`), which then count instead. The "-0" opens the range to the prereleases of
	// its lower bound, which is what the builds before the first release are.
	minimumVersions: ["^0.0.1-0"],
	server: {
		// Minutes a banned address may not connect with us, in either direction; with 0 its connection is
		// closed and it may come back at once.
		banTime: Environment.get(EnvironmentVariables.MAINSAIL_P2P_PEER_BAN_TIME, 3),
		hostname: Environment.get(EnvironmentVariables.MAINSAIL_P2P_HOST, "0.0.0.0"),
		// Minutes an address may not connect to us after an inbound connection of its own closed soon after
		// it was accepted (MIN_INBOUND_LIFETIME); 0 switches the ban off.
		inboundBanTime: Environment.get(EnvironmentVariables.MAINSAIL_P2P_INBOUND_BAN_TIME, 1),
		// Connections others opened to us, and connections we dialed, that may exist at once. Each side
		// has its own limit: a further inbound socket is refused as full, a further dial is not made.
		maxInboundConnections: Environment.get(EnvironmentVariables.MAINSAIL_P2P_MAX_INBOUND_CONNECTIONS, 50),
		maxOutboundConnections: Environment.get(EnvironmentVariables.MAINSAIL_P2P_MAX_OUTBOUND_CONNECTIONS, 50),
		// Connections of one direction that may exist at once with addresses of one /24 subnet.
		maxSameSubnetConnections: Environment.get(EnvironmentVariables.MAINSAIL_P2P_MAX_PEERS_SAME_SUBNET, 5),
		port: Environment.get(EnvironmentVariables.MAINSAIL_P2P_PORT, 4002),
	},
	// The only addresses we connect with, written like the blacklist; by default every address.
	whitelist: ["*"],
};
