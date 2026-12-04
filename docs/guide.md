# hono-idempotency guide

The [README](../README.md) covers setup and the everyday API. This guide covers every store and
option in detail. Every TypeScript example here is type-checked in CI.

- [How a request is handled](#how-a-request-is-handled)
- [Stores](#stores)
  - [Memory](#memory) · [Redis](#redis) · [Cloudflare D1](#cloudflare-d1) ·
    [Durable Objects](#durable-objects) · [Cloudflare KV](#cloudflare-kv)
  - [Choosing a store](#choosing-a-store) · [Purging expired records](#purging-expired-records) ·
    [Writing your own store](#writing-your-own-store)
- [Options in detail](#options-in-detail)
- [Custom error responses](#custom-error-responses)

## How a request is handled

1. Requests whose method is not in `methods`, or that `skipRequest` opts out, pass through.
2. The key comes from `headerName` (or from `key`). No key: the request passes through, unless
   `required: true`, which returns `400 MISSING_KEY`.
3. The key is checked against `maxKeyLength` and the body against `maxBodySize`.
4. The request is fingerprinted (by default, SHA-256 of method, path and body).
5. If the store has a finished record for the key, its response is replayed with
   `Idempotency-Replayed: true`. A different fingerprint returns `422 FINGERPRINT_MISMATCH`.
   A record that is still processing returns `409 CONFLICT`.
6. Otherwise the middleware locks the key, runs the handler and stores a 2xx response. A non-2xx
   response or a thrown error deletes the lock, so the client can retry with the same key
   ([ADR-0001](adr/0001-cache-only-2xx-responses.md)).

The store key is `${prefix}:${method}:${path}:${key}`, with the prefix and the key URI-encoded and
the prefix left out when `cacheKeyPrefix` is not set.

## Stores

### Memory

For development and single-instance servers. Records live in the process.

```ts
import { memoryStore } from "hono-idempotency/stores/memory";

const store = memoryStore({
	ttl: 24 * 60 * 60 * 1000, // milliseconds; 24 hours is the default
	maxSize: 10_000, // optional; oldest finished entries are evicted first
});
```

### Redis

`redisStore` locks with `SET NX EX`, the strongest guarantee of all the stores, and Redis expires
records on its own. The client must accept `set(key, value, { NX, EX })`, as
[node-redis](https://github.com/redis/node-redis) does:

```ts
import { redisStore } from "hono-idempotency/stores/redis";
import { createClient } from "redis";

const client = await createClient({ url: process.env.REDIS_URL }).connect();
const store = redisStore({ client, ttl: 86400 }); // seconds; 24 hours is the default
```

[ioredis](https://github.com/redis/ioredis) takes positional arguments, so wrap it:

```ts
import Redis from "ioredis";
import { redisStore } from "hono-idempotency/stores/redis";

const redis = new Redis(process.env.REDIS_URL);

const store = redisStore({
	client: {
		get: (key) => redis.get(key),
		set: (key, value, { NX, EX = 86400 } = {}) =>
			NX ? redis.set(key, value, "EX", EX, "NX") : redis.set(key, value, "EX", EX),
		del: (...keys) => redis.del(...keys),
	},
});
```

[@upstash/redis](https://github.com/upstash/redis-js) (HTTP, works on the edge) takes lowercase
options and parses JSON on read by default, so turn that off and wrap it:

```ts
import { Redis } from "@upstash/redis";
import { redisStore } from "hono-idempotency/stores/redis";

const redis = new Redis({
	url: process.env.UPSTASH_REDIS_REST_URL,
	token: process.env.UPSTASH_REDIS_REST_TOKEN,
	automaticDeserialization: false,
});

const store = redisStore({
	client: {
		get: (key) => redis.get<string>(key),
		set: (key, value, { NX, EX = 86400 } = {}) =>
			NX ? redis.set(key, value, { nx: true, ex: EX }) : redis.set(key, value, { ex: EX }),
		del: (...keys) => redis.del(...keys),
	},
});
```

### Cloudflare D1

Strong consistency through SQL. The table is created on first use. Bindings come from the
[importable `env`](https://developers.cloudflare.com/changelog/2025-03-17-importable-env/), so the
store is created once per isolate and its `CREATE TABLE IF NOT EXISTS` runs once.

```ts
import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { idempotency } from "hono-idempotency";
import { d1Store } from "hono-idempotency/stores/cloudflare-d1";

const store = d1Store({
	database: env.IDEMPOTENCY_DB,
	tableName: "idempotency_keys", // default; must match /^[a-zA-Z_][a-zA-Z0-9_]*$/
	ttl: 86400, // seconds; 24 hours is the default
});

const app = new Hono();
app.use("/api/*", idempotency({ store, cacheKeyPrefix: (c) => c.req.header("X-Tenant-Id") ?? "anon" }));
```

Expired rows are ignored but stay in the table until you [purge](#purging-expired-records) them.

### Durable Objects

A Durable Object has one writer, so locking is atomic without extra work. Create the store inside
your Durable Object class:

```ts
import { DurableObject } from "cloudflare:workers";
import { durableObjectStore } from "hono-idempotency/stores/durable-objects";

export class IdempotencyDO extends DurableObject {
	store = durableObjectStore({
		storage: this.ctx.storage,
		ttl: 24 * 60 * 60 * 1000, // milliseconds; 24 hours is the default
	});

	// Expose the store over RPC or fetch() to your Worker.
}
```

Durable Object storage has no TTL. Expired records are ignored on `get()` and `lock()` and removed
by `purge()`; call it periodically to reclaim space.

### Cloudflare KV

```ts
import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { idempotency } from "hono-idempotency";
import { kvStore } from "hono-idempotency/stores/cloudflare-kv";

const store = kvStore({ namespace: env.IDEMPOTENCY_KV, ttl: 86400 }); // seconds, at least 60

const app = new Hono();
app.use("/api/*", idempotency({ store, cacheKeyPrefix: (c) => c.req.header("X-Tenant-Id") ?? "anon" }));
```

KV is eventually consistent. Two concurrent requests with the same key that reach different edge
locations can both get the lock, so in rare cases the handler runs twice. Use D1 or Durable
Objects when that is not acceptable.

### Choosing a store

| | Memory | Redis | Cloudflare KV | Cloudflare D1 | Durable Objects |
| --- | --- | --- | --- | --- | --- |
| **Consistency** | Strong (one instance) | Strong | Eventual | Strong | Strong (single writer) |
| **Durability** | None (process memory) | Durable | Durable | Durable | Durable |
| **Lock** | Atomic (in-process `Map`) | Atomic (`SET NX`) | Not atomic across locations | Atomic (`INSERT OR IGNORE`) | Atomic (single writer) |
| **Expiry** | Swept on access | Redis `EX` | KV `expirationTtl` | Filtered by `created_at`; `purge()` deletes | Filtered by `createdAt`; `purge()` deletes |
| **Setup** | None | A Redis connection | A KV binding | A D1 binding | A Durable Object binding |

Start with `memoryStore()` in development. On Node.js, use Redis. On Workers, use D1 or Durable
Objects for strong consistency, or KV when an occasional duplicate is acceptable.

### Purging expired records

Every store has `purge()`, which deletes expired records and returns how many it removed. It
matters most for D1, where expired rows are hidden but still stored. For Redis and KV it does
nothing and returns 0, because they expire records themselves.

```ts
import { d1Store } from "hono-idempotency/stores/cloudflare-d1";

type Env = { IDEMPOTENCY_DB: D1Database };

// A scheduled Worker that purges on a cron trigger
export default {
	async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
		ctx.waitUntil(d1Store({ database: env.IDEMPOTENCY_DB }).purge());
	},
};
```

### Writing your own store

Implement `IdempotencyStore`. `lock()` must be atomic: it returns `false` when the key already
exists. See [ADR-0003](adr/0003-pluggable-store-with-optimistic-locking.md).

```ts no-check
import type { IdempotencyStore } from "hono-idempotency";

const customStore: IdempotencyStore = {
	async get(key) { /* return the record, or undefined */ },
	async lock(key, record) { /* store the record if the key is free; return false if not */ },
	async complete(key, response) { /* attach the response and mark the record completed */ },
	async delete(key) { /* remove the record */ },
	async purge() { /* delete expired records; return how many */ },
};
```

## Options in detail

### `key`

Take the key from somewhere other than a header. Webhook senders such as Stripe retry deliveries
without an `Idempotency-Key`, but each delivery carries a stable event ID:

```ts
import { env } from "cloudflare:workers";
import { idempotency } from "hono-idempotency";
import { kvStore } from "hono-idempotency/stores/cloudflare-kv";

idempotency({
	// Keep records at least as long as the sender retries (Stripe: up to 3 days)
	store: kvStore({ namespace: env.IDEMPOTENCY_KV, ttl: 3 * 24 * 60 * 60 }),
	cacheKeyPrefix: "stripe",
	key: async (c) => (await c.req.json<{ id?: string }>()).id,
});
```

When `key` is set, `headerName` is ignored. Return `undefined` or `""` when the request has no
key. `required`, `maxKeyLength` and the fingerprint check apply to the returned key as they do to a
header. A number is used as its decimal string (Shopify, for one, uses numeric IDs), and any other
non-string value counts as no key.

Set the store's `ttl` to at least the sender's retry window. Records last 24 hours by default, so a
redelivery after that runs the handler again. [hono-webhook-verify](https://github.com/paveg/hono-webhook-verify)
exposes the sender's delivery ID as `c.get("webhookId")` for most providers.

### `skipRequest`

Opt a request out, for example a health check:

```ts
import { idempotency } from "hono-idempotency";
import { memoryStore } from "hono-idempotency/stores/memory";

idempotency({
	store: memoryStore(),
	skipRequest: (c) => c.req.path === "/api/health",
});
```

### `cacheKeyPrefix`

Namespace keys so that two tenants (or environments) using the same key never collide:

```ts
import { idempotency } from "hono-idempotency";
import { memoryStore } from "hono-idempotency/stores/memory";

idempotency({ store: memoryStore(), cacheKeyPrefix: "production" });

idempotency({
	store: memoryStore(),
	cacheKeyPrefix: (c) => c.req.header("X-Tenant-Id") ?? "default",
});
```

The callback receives Hono's base `Context`, so a typed variable needs a cast:
`c.get("userId") as string`.

### `fingerprint`

The default fingerprint is a SHA-256 of the method, path and body. Replace it to decide yourself
what counts as the same request:

```ts
import { idempotency } from "hono-idempotency";
import { memoryStore } from "hono-idempotency/stores/memory";

idempotency({
	store: memoryStore(),
	fingerprint: (c) => `${c.req.method}:${c.req.path}`, // ignore the body
});
```

### `maxBodySize`

No limit by default. When set, `Content-Length` is checked first and then the real body, and a
larger request gets `413 BODY_TOO_LARGE`. It only applies to requests that have a key.

### `onCacheHit` and `onCacheMiss`

Called when a stored response is replayed, and when a new request gets the lock. Errors they throw
are swallowed, so they cannot break a request.

```ts
import { idempotency } from "hono-idempotency";
import { memoryStore } from "hono-idempotency/stores/memory";

idempotency({
	store: memoryStore(),
	onCacheHit: (key) => console.log("idempotency hit", { key }),
	onCacheMiss: (key) => console.log("idempotency miss", { key }),
});
```

### All options at once

```ts
import { idempotency } from "hono-idempotency";
import { memoryStore } from "hono-idempotency/stores/memory";

idempotency({
	store: memoryStore(), // required
	headerName: "Idempotency-Key", // default
	required: false, // default
	methods: ["POST", "PATCH"], // default
	maxKeyLength: 256, // default, in UTF-8 bytes
	maxBodySize: 1024 * 1024, // no default
	fingerprint: (c) => `${c.req.method}:${c.req.path}`,
	skipRequest: (c) => c.req.path === "/api/health",
	cacheKeyPrefix: (c) => c.req.header("X-Tenant-Id") ?? "default",
	onError: (error, c) => c.json({ error: error.title }, 400),
	onCacheHit: (key) => console.log("hit", key),
	onCacheMiss: (key) => console.log("miss", key),
});
```

## Custom error responses

Every error carries a `code` (`MISSING_KEY`, `KEY_TOO_LONG`, `CONFLICT`, `BODY_TOO_LARGE`,
`FINGERPRINT_MISMATCH`) besides the RFC 9457 fields. Its `type` is
`https://hono-idempotency.dev/errors/<kebab-case code>`.

```ts
import { idempotency, type ProblemDetail, problemResponse } from "hono-idempotency";
import { memoryStore } from "hono-idempotency/stores/memory";

idempotency({
	store: memoryStore(),
	onError: (error: ProblemDetail, c) => {
		if (error.code === "FINGERPRINT_MISMATCH") {
			return c.json({ error: "Request body changed" }, 422);
		}
		// Keep the default RFC 9457 response for everything else
		return problemResponse(error);
	},
});
```

When [hono-problem-details](https://github.com/paveg/hono-problem-details) is installed, the default
responses are built with it; otherwise a built-in fallback is used.
