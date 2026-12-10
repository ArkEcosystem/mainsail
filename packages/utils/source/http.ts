import type { ClientRequest, IncomingMessage, RequestOptions } from "http";
import type { JsonArray, JsonObject, Primitive } from "type-fest";

import { globalAgent as httpGlobalAgent, request as httpRequest } from "http";
import { globalAgent as httpsGlobalAgent, request as httpsRequest } from "https";
import { URL } from "url";

import { ensureError } from "./ensure-error.js";
import { isObject } from "./is-object.js";

// Longest a request may take from its start to the end of its response, whatever arrives meanwhile.
const MAX_DURATION = 30_000;

const sendRequest = <T>(method: string, url: string, options?: HttpOptions): Promise<HttpResponse<T>> =>
	new Promise((resolve, reject) => {
		if (!isObject(options)) {
			options = {};
		}

		const parsedUrl = new URL(url);
		if (!parsedUrl) {
			throw new Error("failed to parseURL");
		}

		const { globalAgent, request } =
			parsedUrl.protocol === "https:"
				? { globalAgent: httpsGlobalAgent, request: httpsRequest }
				: { globalAgent: httpGlobalAgent, request: httpRequest };

		options = { ...options };
		options.host = parsedUrl.host;
		options.hostname = parsedUrl.hostname.startsWith("[") ? parsedUrl.hostname.slice(1, -1) : parsedUrl.hostname;
		options.port = parsedUrl.port;
		options.protocol = parsedUrl.protocol;
		options.method = method.toLowerCase();

		if (parsedUrl.pathname) {
			options.path = parsedUrl.pathname;
		}

		if (parsedUrl.search) {
			options.path += parsedUrl.search;
		}

		if ((options.protocol === "http:" || options.protocol === "https:") && options.agent === undefined) {
			options.agent = globalAgent;
		}

		if (options.timeout === undefined) {
			options.timeout = 1500;
		}

		const maxContentLength = options.maxContentLength ?? Number.MAX_SAFE_INTEGER;
		const request_: ClientRequest = request(options, (r: IncomingMessage): void => {
			const remoteAddress = r.socket?.remoteAddress;

			let accumulator = "";
			let readBytes = 0;

			r.setEncoding("utf8");

			r.on("data", (chunk: string) => {
				readBytes += Buffer.byteLength(chunk, "utf8");

				if (readBytes > maxContentLength) {
					r.destroy(new Error("response too large"));
					return;
				}

				accumulator += chunk;
			});

			r.on("end", (): void => {
				const response: HttpResponse = {
					data: "",
					headers: r.rawHeaders,
					method,
					remoteAddress,
					statusCode: r.statusCode,
					statusMessage: r.statusMessage,
				};

				const type: string | undefined = r.headers["content-type"];

				if (type && accumulator && type.includes("application/json")) {
					try {
						accumulator = JSON.parse(accumulator);
					} catch (rawError) {
						const error = ensureError(rawError);
						return reject(new HttpError(response, error));
					}
				}

				response.statusCode = r.statusCode;
				response.statusMessage = r.statusMessage;
				response.data = accumulator;

				if (r.statusCode && r.statusCode >= 400) {
					return reject(new HttpError(response));
				}

				return resolve(response as HttpResponse<T>);
			});
		});

		request_.on("error", reject);

		request_.on("timeout", () => request_.destroy(new Error("Request timed out")));

		// The timeout above is for the gap between two signs of life, so a server that sends a byte now
		// and then never runs into it. This one is for the request as a whole.
		const deadline = setTimeout(() => request_.destroy(new Error("Request took too long")), MAX_DURATION);

		// The exchange is over, one way or the other. If the response ended, this comes after it and changes
		// nothing; if the connection went first (a body cut short, an answer that is no response), nothing
		// else would ever settle the request.
		request_.on("close", () => {
			clearTimeout(deadline);
			reject(new Error("Connection closed before the response was complete"));
		});

		if (options.body) {
			const body: string = JSON.stringify(options.body, (_, value) =>
				typeof value === "bigint" ? value.toString() : value,
			);

			request_.setHeader("content-type", "application/json");
			request_.setHeader("content-length", Buffer.byteLength(body));
			request_.write(body);
		}

		request_.end();
	});

export type HttpBody = Record<string, Primitive | JsonObject | JsonArray>;

export type HttpOptions = RequestOptions & {
	maxContentLength?: number;
	body?: HttpBody;
};

export type HttpResponse<T = unknown> = {
	method: string | undefined;
	statusCode: number | undefined;
	statusMessage: string | undefined;
	data: T;
	headers: string[];
	remoteAddress: string | undefined;
};

export class HttpError extends Error {
	public readonly response!: Pick<HttpResponse, "data" | "headers" | "statusCode" | "statusMessage">;

	public constructor(response: HttpResponse, error?: Error) {
		const message: string | undefined = error ? error.message : response.statusMessage;

		super(message);

		Object.defineProperty(this, "message", {
			enumerable: false,
			value: message,
		});

		Object.defineProperty(this, "name", {
			enumerable: false,
			value: this.constructor.name,
		});

		Object.defineProperty(this, "response", {
			enumerable: false,
			value: {
				data: response.data,
				headers: response.headers,
				statusCode: response.statusCode,
				statusMessage: response.statusMessage,
			},
		});

		Error.captureStackTrace(this, this.constructor);
	}
}

export const http = {
	delete: (url: string, options?: HttpOptions): Promise<HttpResponse> => sendRequest("DELETE", url, options),
	get: <T>(url: string, options?: HttpOptions): Promise<HttpResponse<T>> => sendRequest("GET", url, options),
	head: (url: string, options?: HttpOptions): Promise<HttpResponse> => sendRequest("HEAD", url, options),
	patch: (url: string, options?: HttpOptions): Promise<HttpResponse> => sendRequest("PATCH", url, options),
	post: <T>(url: string, options?: HttpOptions): Promise<HttpResponse<T>> => sendRequest("POST", url, options),
	put: (url: string, options?: HttpOptions): Promise<HttpResponse> => sendRequest("PUT", url, options),
};
