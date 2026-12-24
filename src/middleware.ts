import type { Context } from "hono";
import { createMiddleware } from "hono/factory";

import { getHonoProblemDetails } from "./compat.js";
import {
	clampHttpStatus,
	IdempotencyErrors,
	type ProblemDetail,
	problemResponse,
} from "./errors.js";
import { generateFingerprint, timingSafeEqual } from "./fingerprint.js";
import {
	type IdempotencyEnv,
	type IdempotencyOptions,
	RECORD_STATUS_PROCESSING,
	type StoredResponse,
} from "./types.js";

const DEFAULT_METHODS = ["POST", "PATCH"];
const DEFAULT_MAX_KEY_LENGTH = 256;
// Headers unsafe to replay — session cookies could leak across users
const EXCLUDED_STORE_HEADERS = new Set(["set-cookie", "content-length", "transfer-encoding"]);
const DEFAULT_RETRY_AFTER = "1";
const REPLAY_HEADER = "Idempotency-Replayed";
const BINARY_CHUNK = 0x2000;
const encoder = new TextEncoder();
const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);
// Lone UTF-16 surrogates make encodeURIComponent throw. A header value cannot
// carry one, but a key returned by the `key` option (e.g. from a JSON body) or a
// cacheKeyPrefix can.
// Encode them as %uXXXX, which encodeURIComponent never emits, so distinct keys
// stay distinct and well-formed keys encode exactly as before.
const LONE_SURROGATE = /([\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/;

const encodeKey = (key: string): string =>
	key
		.split(LONE_SURROGATE)
		.map((part, i) =>
			i % 2 === 1
				? `%u${part.charCodeAt(0).toString(16).toUpperCase()}`
				: encodeURIComponent(part),
		)
		.join("");

// The `key` option's Context is loosely typed, so a JSON body ID can arrive as a
// number (e.g. Shopify) or any other value at runtime. Numbers keep their decimal
// form; anything else is treated as no key.
const toKey = (value: unknown): string | undefined => {
	if (typeof value === "string") return value;
	if (typeof value === "number") return String(value);
	return undefined;
};

const GLOBAL_KEYS_WARNING = `[hono-idempotency] WARNING: cacheKeyPrefix is not configured.
  Two users sending the same Idempotency-Key will replay each other's cached responses (cross-tenant data leak).
  Fix:
    cacheKeyPrefix: (c) => \`\${c.get("user")?.id ?? "anon"}:\`
  Single-tenant? Set dangerouslyAllowGlobalKeys: true to silence.
  Docs: https://github.com/paveg/hono-idempotency#cachekeyprefix`;

function shouldWarnGlobalKeys(options: IdempotencyOptions): boolean {
	if (options.dangerouslyAllowGlobalKeys === true) return false;
	if (options.cacheKeyPrefix !== undefined) return false;
	const methods = options.methods ?? DEFAULT_METHODS;
	return methods.some((m) => MUTATING_METHODS.has(m.toUpperCase()));
}

/**
 * Read the request body as text, buffering at most `limit` bytes. Returns
 * undefined, without reading further, once the body passes the limit, so a
 * chunked body with no Content-Length cannot grow without bound. The bytes go
 * into Hono's body cache, so the fingerprint and the handler can read the body
 * again, and a body an earlier middleware cached is read from there.
 */
async function readBodyWithinLimit(c: Context, limit: number): Promise<string | undefined> {
	if (Object.keys(c.req.bodyCache).length > 0) {
		const cached = await c.req.arrayBuffer();
		return cached.byteLength > limit ? undefined : new TextDecoder().decode(cached);
	}

	// Copy chunks into one buffer that doubles as it fills: holding each chunk
	// would cost ~200 bytes of overhead per 1-byte chunk.
	let buffer = new Uint8Array(0);
	let total = 0;
	const body = c.req.raw.body;
	if (body) {
		const reader = body.getReader();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			const end = total + value.byteLength;
			if (end > limit) {
				// Not awaited: a stream whose cancel never settles must not hang the request.
				reader.cancel().catch(() => {});
				return undefined;
			}
			if (end > buffer.byteLength) {
				const grown = new Uint8Array(Math.min(limit, Math.max(end, buffer.byteLength * 2)));
				grown.set(buffer.subarray(0, total));
				buffer = grown;
			}
			buffer.set(value, total);
			total = end;
		}
	}

	const bytes = buffer.slice(0, total).buffer;
	// Hono types bodyCache as Partial<Body> but stores the promises the Body methods return.
	(c.req.bodyCache as Record<string, Promise<ArrayBuffer>>).arrayBuffer = Promise.resolve(bytes);
	return new TextDecoder().decode(bytes);
}

export function idempotency(options: IdempotencyOptions) {
	if (shouldWarnGlobalKeys(options)) {
		console.warn(GLOBAL_KEYS_WARNING);
	}
	const {
		store,
		headerName = "Idempotency-Key",
		key: keyExtractor,
		fingerprint: customFingerprint,
		required = false,
		methods = DEFAULT_METHODS,
		maxKeyLength = DEFAULT_MAX_KEY_LENGTH,
		skipRequest,
		onError,
		cacheKeyPrefix,
		maxBodySize,
		onCacheHit,
		onCacheMiss,
	} = options;
	// null has always meant "no limit" to JavaScript callers
	if (maxBodySize != null && (typeof maxBodySize !== "number" || !(maxBodySize >= 0))) {
		throw new Error("idempotency: maxBodySize must be a non-negative number");
	}

	const upperMethods = methods.map((m) => m.toUpperCase());

	return createMiddleware<IdempotencyEnv>(async (c, next) => {
		if (!upperMethods.includes(c.req.method)) {
			return next();
		}

		if (skipRequest && (await skipRequest(c))) {
			return next();
		}

		const errorResponse = async (
			problem: ProblemDetail,
			extraHeaders?: Record<string, string>,
		) => {
			if (onError) return onError(problem, c);
			const pd = await getHonoProblemDetails();
			if (pd) {
				const response = pd
					.problemDetails({
						type: problem.type,
						title: problem.title,
						status: problem.status,
						detail: problem.detail,
						extensions: { code: problem.code },
					})
					.getResponse();
				if (extraHeaders) {
					for (const [key, value] of Object.entries(extraHeaders)) {
						response.headers.set(key, value);
					}
				}
				return response;
			}
			return problemResponse(problem, extraHeaders);
		};

		// Reads at most maxBodySize bytes into Hono's body cache, so later reads come from there.
		const bodyOverLimit = async (): Promise<boolean> => {
			if (maxBodySize == null) return false;
			const cl = c.req.header("Content-Length");
			if (cl) {
				const parsed = Number.parseInt(cl, 10);
				if (parsed < 0 || parsed > maxBodySize) return true;
			}
			return (await readBodyWithinLimit(c, maxBodySize)) === undefined;
		};
		const bodyTooLarge = () =>
			errorResponse(IdempotencyErrors.bodyTooLarge(maxBodySize as number));

		// A key extractor may read the body (e.g. a webhook event ID), so meter it first.
		if (keyExtractor && (await bodyOverLimit())) {
			return bodyTooLarge();
		}

		const key = keyExtractor ? toKey(await keyExtractor(c)) : c.req.header(headerName);

		if (!key) {
			if (required) {
				return errorResponse(IdempotencyErrors.missingKey());
			}
			return next();
		}

		if (encoder.encode(key).length > maxKeyLength) {
			return errorResponse(IdempotencyErrors.keyTooLong(maxKeyLength));
		}

		if (!keyExtractor && (await bodyOverLimit())) {
			return bodyTooLarge();
		}

		const fingerprintOf = async (ctx: Context): Promise<string> =>
			customFingerprint
				? customFingerprint(ctx)
				: generateFingerprint(
						ctx.req.method,
						ctx.req.path + new URL(ctx.req.url).search,
						await ctx.req.arrayBuffer(),
					);

		const rawPrefix =
			typeof cacheKeyPrefix === "function" ? await cacheKeyPrefix(c) : cacheKeyPrefix;
		// Encode user-controlled components to prevent delimiter injection
		const encodedKey = encodeKey(key);
		const baseKey = `${c.req.method}:${c.req.path}:${encodedKey}`;
		const storeKey = rawPrefix ? `${encodeKey(rawPrefix)}:${baseKey}` : baseKey;

		const existing = await store.get(storeKey);

		if (existing) {
			if (existing.status === RECORD_STATUS_PROCESSING) {
				return errorResponse(IdempotencyErrors.conflict(), {
					"Retry-After": DEFAULT_RETRY_AFTER,
				});
			}

			const fp = await fingerprintOf(c);

			if (!timingSafeEqual(existing.fingerprint, fp)) {
				return errorResponse(IdempotencyErrors.fingerprintMismatch());
			}

			if (existing.response) {
				await safeHook(onCacheHit, key, c);
				return replayResponse(existing.response);
			}

			// Completed but no response — corrupt record; delete so lock() can re-acquire
			await store.delete(storeKey);
		}

		const fp = await fingerprintOf(c);

		const record = {
			key,
			fingerprint: fp,
			status: RECORD_STATUS_PROCESSING,
			createdAt: Date.now(),
		};

		const locked = await store.lock(storeKey, record);
		if (!locked) {
			return errorResponse(IdempotencyErrors.conflict(), {
				"Retry-After": DEFAULT_RETRY_AFTER,
			});
		}

		c.set("idempotencyKey", key);
		await safeHook(onCacheMiss, key, c);

		try {
			await next();
		} catch (err) {
			await store.delete(storeKey);
			throw err;
		}

		const res = c.res;
		if (!res.ok) {
			// Non-2xx: delete key (Stripe pattern) so client can retry
			await store.delete(storeKey);
			return;
		}

		let resBytes: ArrayBuffer;
		try {
			resBytes = await res.arrayBuffer();
		} catch (err) {
			await store.delete(storeKey);
			throw err;
		}
		const resHeaders: Record<string, string> = {};
		res.headers.forEach((v, k) => {
			if (!EXCLUDED_STORE_HEADERS.has(k.toLowerCase())) {
				resHeaders[k] = v;
			}
		});

		await store.complete(storeKey, {
			status: res.status,
			headers: resHeaders,
			...encodeBody(resBytes),
		});

		// Rebuild response since we consumed body
		c.res = new Response(bodyOrNull(resBytes, resBytes.byteLength), {
			status: res.status,
			headers: res.headers,
		});
	});
}

// Hook errors must not break idempotency guarantees
async function safeHook<C>(
	fn: ((key: string, c: C) => void | Promise<void>) | undefined,
	key: string,
	c: C,
): Promise<void> {
	if (!fn) return;
	try {
		await fn(key, c);
	} catch {
		// Swallow — hooks are for observability, not control flow
	}
}

// A 204 or 205 response must be built with a null body: even an empty one makes Response throw.
function bodyOrNull<T extends BodyInit>(body: T, length: number): T | null {
	return length === 0 ? null : body;
}

// Keeps a leading BOM; throws on bytes that are not UTF-8.
const strictDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// Text stays readable in the store; anything that is not UTF-8 is kept as base64.
function encodeBody(bytes: ArrayBuffer): Pick<StoredResponse, "body" | "bodyEncoding"> {
	try {
		return { body: strictDecoder.decode(bytes) };
	} catch {
		// In chunks: one call per byte is slow, and one call for all of them overflows the stack.
		const view = new Uint8Array(bytes);
		let binary = "";
		for (let i = 0; i < view.length; i += BINARY_CHUNK) {
			binary += String.fromCharCode.apply(
				null,
				view.subarray(i, i + BINARY_CHUNK) as unknown as number[],
			);
		}
		return { body: btoa(binary), bodyEncoding: "base64" };
	}
}

function fromBase64(base64: string): Uint8Array<ArrayBuffer> {
	// An index loop, not Uint8Array.from(binary, fn): that walks the string iterator, ~30x slower.
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

function replayResponse(stored: StoredResponse) {
	const headers = new Headers(stored.headers);
	headers.set(REPLAY_HEADER, "true");

	const body = stored.bodyEncoding === "base64" ? fromBase64(stored.body) : stored.body;
	return new Response(bodyOrNull(body, body.length), {
		status: clampHttpStatus(stored.status),
		headers,
	});
}
