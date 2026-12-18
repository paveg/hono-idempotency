import type { Context, Env } from "hono";

import type { ProblemDetail } from "./errors.js";
import type { IdempotencyStore } from "./stores/types.js";

export const RECORD_STATUS_PROCESSING = "processing" as const;
export const RECORD_STATUS_COMPLETED = "completed" as const;

export interface IdempotencyEnv extends Env {
	Variables: {
		idempotencyKey: string | undefined;
	};
}

export interface StoredResponse {
	status: number;
	headers: Record<string, string>;
	/** UTF-8 text, or base64 when `bodyEncoding` is "base64". */
	body: string;
	/** Set when the response body was not valid UTF-8. */
	bodyEncoding?: "base64";
}

export interface IdempotencyRecord {
	key: string;
	fingerprint: string;
	status: "processing" | "completed";
	response?: StoredResponse;
	createdAt: number;
}

export interface IdempotencyOptions {
	store: IdempotencyStore;
	headerName?: string;
	/**
	 * Custom key extractor. When set, the key is taken from this function and
	 * `headerName` is ignored. Return `undefined` (or an empty string) when the
	 * request has no key; `required` and `maxKeyLength` apply to the result.
	 * At runtime a number is used as its decimal string, and any other
	 * non-string value is treated as no key.
	 *
	 * Use it for requests whose sender cannot set an Idempotency-Key header,
	 * such as webhooks: `key: (c) => c.get("webhookId")`.
	 */
	key?: (c: Context) => string | undefined | Promise<string | undefined>;
	fingerprint?: (c: Context) => string | Promise<string>;
	required?: boolean;
	methods?: string[];
	maxKeyLength?: number;
	/**
	 * Maximum request body size in bytes. Pre-checked via Content-Length header,
	 * then counted while the body streams in: no more than this many bytes are
	 * buffered. Must be a non-negative number.
	 * With a header key, requests without the header bypass this check. With
	 * `key`, the body is metered before `key` runs, so every request is checked.
	 * After a 413 the body cannot be read, including in `onError`.
	 */
	maxBodySize?: number;
	/** Should be a lightweight, side-effect-free predicate. Avoid reading the request body. */
	skipRequest?: (c: Context) => boolean | Promise<boolean>;
	/** Return a Response with an error status (4xx/5xx). Returning 2xx bypasses idempotency guarantees. */
	onError?: (error: ProblemDetail, c: Context) => Response | Promise<Response>;
	cacheKeyPrefix?: string | ((c: Context) => string | Promise<string>);
	/**
	 * Called when a cached response is about to be replayed.
	 * Errors are swallowed — hooks must not affect request processing.
	 * `key` is the raw header value; sanitize before logging to prevent log injection.
	 */
	onCacheHit?: (key: string, c: Context) => void | Promise<void>;
	/**
	 * Called when a new request acquires the lock (before the handler runs).
	 * Fires on each lock acquisition, including retries after prior failures.
	 * Errors are swallowed — hooks must not affect request processing.
	 */
	onCacheMiss?: (key: string, c: Context) => void | Promise<void>;
	/**
	 * Opt out of the multi-tenant safety warning.
	 *
	 * When `cacheKeyPrefix` is not set and `methods` includes any state-mutating
	 * method (POST/PATCH/PUT/DELETE), the middleware emits a one-time
	 * `console.warn` at factory construction time. Set this to `true` to
	 * acknowledge that the deployment is single-tenant and silence the warning.
	 *
	 * @default false
	 */
	dangerouslyAllowGlobalKeys?: boolean;
}
