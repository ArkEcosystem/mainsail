import { EnvironmentVariables } from "@mainsail/constants";
import { Environment } from "@mainsail/kernel";

// The settings of the peer layer. The listening address, minimumVersions, whitelist, blacklist, the ban
// times and the limits on connections live in the @mainsail/p2p-websocket configuration: the transport
// decides which addresses and versions it connects with and how many connections it keeps. The API nodes and the
// statistics have their own packages and settings. A whitelist of the seeds keeps a node among them,
// and a minimumNetworkReach of 0 lets it run without peers.
export const defaults = {
	maxPeersBroadcast: Environment.get(EnvironmentVariables.MAINSAIL_P2P_MAX_PEERS_BROADCAST, 4),
	minimumNetworkReach: Environment.get(EnvironmentVariables.MAINSAIL_P2P_MIN_NETWORK_REACH, 20),
	transactionPoolPort: Environment.get(EnvironmentVariables.MAINSAIL_API_TRANSACTION_POOL_PORT, 4007),
};
