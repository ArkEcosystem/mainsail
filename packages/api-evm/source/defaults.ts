import { EnvironmentVariables } from "@mainsail/constants";
import { Environment } from "@mainsail/kernel";
import { getHeapStatistics } from "v8";

const HEAP_PER_CONCURRENT_REQUEST = 200_000_000;

export const defaults = {
	plugins: {
		rateLimit: {
			blacklist:
				Environment.get<undefined>(EnvironmentVariables.MAINSAIL_API_EVM_RATE_LIMIT_BLACKLIST)?.split(",") ??
				[],
			duration: Environment.get(EnvironmentVariables.MAINSAIL_API_EVM_RATE_LIMIT_USER_EXPIRES, 60), // Sec
			enabled: !Environment.isTrue(EnvironmentVariables.MAINSAIL_API_EVM_RATE_LIMIT_DISABLED),
			points: Environment.get(EnvironmentVariables.MAINSAIL_API_EVM_RATE_LIMIT_USER_LIMIT, 150),

			whitelist:
				Environment.get<undefined>(EnvironmentVariables.MAINSAIL_API_EVM_RATE_LIMIT_WHITELIST)?.split(",") ??
				[],
		},
		requestQueue: {
			concurrent: Environment.get(
				EnvironmentVariables.MAINSAIL_API_EVM_MAX_CONCURRENT_REQUESTS,
				Math.max(1, Math.floor(getHeapStatistics().heap_size_limit / HEAP_PER_CONCURRENT_REQUEST)),
			),
			queued: Environment.get(EnvironmentVariables.MAINSAIL_API_EVM_MAX_QUEUED_REQUESTS, 1000),
		},
		socketTimeout: 5000,
		trustProxy: Environment.isTrue(EnvironmentVariables.MAINSAIL_API_EVM_TRUST_PROXY),
		whitelist: ["*"],
	},
	rpc: {
		batchResponseMaxSize: Environment.get(
			EnvironmentVariables.MAINSAIL_API_EVM_BATCH_RESPONSE_MAX_SIZE,
			25_000_000,
		),
	},
	server: {
		http: {
			enabled: !Environment.isTrue(EnvironmentVariables.MAINSAIL_API_EVM_DISABLED),
			host: Environment.get(EnvironmentVariables.MAINSAIL_API_EVM_HOST, "127.0.0.1"),
			port: Environment.get(EnvironmentVariables.MAINSAIL_API_EVM_PORT, 4008),
		},
		https: {
			enabled: Environment.isTrue(EnvironmentVariables.MAINSAIL_API_EVM_SSL),
			host: Environment.get(EnvironmentVariables.MAINSAIL_API_EVM_SSL_HOST, "127.0.0.1"),
			port: Environment.get(EnvironmentVariables.MAINSAIL_API_EVM_SSL_PORT, 8446),
			tls: {
				cert: Environment.get(EnvironmentVariables.MAINSAIL_API_EVM_SSL_CERT),
				key: Environment.get(EnvironmentVariables.MAINSAIL_API_EVM_SSL_KEY),
			},
		},
	},
};
