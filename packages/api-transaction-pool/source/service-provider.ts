import { NamedPlugin, Plugin } from "@hapi/hapi";
import { AbstractServiceProvider, Plugins, ServerConstructor } from "@mainsail/api-common";
import { Identifiers } from "@mainsail/constants";
import { injectable } from "@mainsail/container";
import Joi from "joi";

import Handlers from "./handlers.js";
import { Server } from "./server.js";

@injectable()
export class ServiceProvider extends AbstractServiceProvider<Server> {
	protected httpIdentifier(): symbol {
		return Identifiers.TransactionPool.API.HTTP;
	}

	protected httpsIdentifier(): symbol {
		return Identifiers.TransactionPool.API.HTTPS;
	}

	protected getServerConstructor(): ServerConstructor<Server> {
		return Server;
	}

	protected getHandlers(): NamedPlugin<unknown> {
		return Handlers as unknown as NamedPlugin<unknown>;
	}

	// Booted in transaction-pool-worker/source/handlers/start.ts
	public async boot(): Promise<void> {}

	protected getPlugins(): Plugin<unknown>[] {
		const config = this.config().getRequired<{
			concurrencyLimit: {
				limit: number;
				limitPerIp: number;
			};
			trustProxy: boolean;
			whitelist: string[];
			socketTimeout: number;
			requestQueue: {
				concurrent: number;
				queued: number;
			};
			rateLimit: {
				blacklist: string[];
				duration: number;
				enabled: boolean;
				points: number;
				whitelist: string[];
			};
			transactionRateLimit: {
				duration: number;
				enabled: boolean;
				points: number;
			};
		}>("plugins");

		return [
			{
				options: {
					trustProxy: config.trustProxy,
					whitelist: config.whitelist,
				},
				plugin: Plugins.whitelist,
			},
			{ plugin: Plugins.commaArrayQuery },
			{
				options: {
					...config.rateLimit,
					trustProxy: config.trustProxy,
				},
				plugin: Plugins.rateLimit,
			},
			{
				options: {
					...config.transactionRateLimit,
					enabled: config.rateLimit.enabled && config.transactionRateLimit.enabled,
					headerPrefix: "X-TransactionRateLimit",
					message: "Too many transactions",
					trustProxy: config.trustProxy,
					whitelist: config.rateLimit.whitelist,
				},
				plugin: Plugins.costRateLimit,
			},
			{
				options: {
					limit: config.concurrencyLimit.limitPerIp,
					trustProxy: config.trustProxy,
					whitelist: config.rateLimit.whitelist,
				},
				plugin: Plugins.concurrencyLimitPerIp,
			},
			{
				options: { limit: config.concurrencyLimit.limit },
				plugin: Plugins.concurrencyLimit,
			},
			{
				options: config.requestQueue,
				plugin: Plugins.requestQueue,
			},
			{ plugin: Plugins.uploadTimeout },
			{ plugin: Plugins.pagination },
		] as unknown as Plugin<unknown>[];
	}

	public configSchema(): Joi.ObjectSchema {
		return super.configSchema().concat(
			Joi.object({
				plugins: Joi.object({
					concurrencyLimit: Joi.object({
						limit: Joi.number().integer().min(0).required(),
						limitPerIp: Joi.number().integer().min(0).required(),
					}).required(),
					pagination: Joi.object({
						limit: Joi.number().integer().min(0).required(),
						maxBytes: Joi.number().integer().min(1).required(),
					}).required(),
					rateLimit: Joi.object({
						blacklist: Joi.array().items(Joi.string()).required(),
						duration: Joi.number().integer().min(0).required(),
						enabled: Joi.bool().required(),
						points: Joi.number().integer().min(0).required(),
						whitelist: Joi.array().items(Joi.string()).required(),
					}).required(),
					requestQueue: Joi.object({
						concurrent: Joi.number().integer().min(0).required(),
						queued: Joi.number().integer().min(0).required(),
					}).required(),
					socketTimeout: Joi.number().integer().min(0).required(),
					transactionRateLimit: Joi.object({
						duration: Joi.number().integer().min(1).max(2_147_483).required(),
						enabled: Joi.bool().required(),
						points: Joi.number().integer().min(0).required(),
					}).required(),
					trustProxy: Joi.bool().required(),
					whitelist: Joi.array().items(Joi.string()).required(),
				}).required(),
			}).unknown(true),
		);
	}
}
