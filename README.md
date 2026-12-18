<div align="center">

# hono-idempotency

**Stripe-style `Idempotency-Key` middleware for [Hono](https://hono.dev).**<br>
A retried request replays the first response instead of charging the card twice.

[![npm](https://img.shields.io/npm/v/hono-idempotency)](https://www.npmjs.com/package/hono-idempotency)
[![npm downloads](https://img.shields.io/npm/dw/hono-idempotency)](https://www.npmjs.com/package/hono-idempotency)
[![CI](https://github.com/paveg/hono-idempotency/actions/workflows/ci.yml/badge.svg)](https://github.com/paveg/hono-idempotency/actions/workflows/ci.yml)
[![bundle size](https://img.shields.io/bundlephobia/minzip/hono-idempotency)](https://bundlephobia.com/package/hono-idempotency)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Install](#install) · [Quick start](#quick-start) · [Stores](#stores) · [Options](#options) ·
[Errors](#error-responses) · [Webhooks](#deduplicating-webhooks) · [Guide](docs/guide.md)

</div>

## Why hono-idempotency

Networks fail after the server has done the work. The client retries, and without a guard the
order is placed twice. The client sends an `Idempotency-Key` header, and this middleware makes
sure the handler runs once per key, following the IETF
[Idempotency-Key header draft](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/).

|  |  |
| --- | --- |
| 🔁 **Replays, not re-runs** | A retry with the same key gets the stored response and an `Idempotency-Replayed: true` header. |
| 🧬 **Catches key reuse** | A SHA-256 fingerprint of the request rejects the same key with a different body. |
| 🚦 **Safe under concurrency** | A second request that arrives while the first is running gets `409 Conflict`. |
| ♻️ **Failures stay retryable** | Only 2xx responses are stored, so a client can retry a 4xx or 5xx with the same key. |
| 🗄️ **Bring your store** | Memory, Redis, Cloudflare KV, D1 and Durable Objects, or your own. |
| 🪶 **Runs anywhere** | Web Crypto only, no runtime dependencies. Cloudflare Workers, Deno, Bun and Node.js. |

## Install

```sh
npm install hono-idempotency   # or: pnpm add / bun add / deno add npm:hono-idempotency
```

| Requirement | Version |
| --- | --- |
| Hono | `>=4.13.7` (Hono 4 and Hono 5 are tested in CI) |
| Node.js | `>=22` (CI runs 22, 24 and 26) |
| TypeScript | 5.0 or later. The published types are checked against 5.0 through 7.0 in CI. |

## Quick start

```ts
import { Hono } from "hono";
import { idempotency } from "hono-idempotency";
import { memoryStore } from "hono-idempotency/stores/memory";

const app = new Hono();

app.use("/api/*", idempotency({ store: memoryStore() }));

app.post("/api/payments", async (c) => {
	const { amount } = await c.req.json<{ amount: number }>();
	// Runs once per Idempotency-Key. Retries get the stored response.
	return c.json({ id: crypto.randomUUID(), amount }, 201);
});
```

```sh
curl -X POST localhost:3000/api/payments -H 'Idempotency-Key: 8e03978e' -d '{"amount":1000}'
# 201 {"id":"6f1c…","amount":1000}

# Same key, same body: the stored response, with Idempotency-Replayed: true
curl -X POST localhost:3000/api/payments -H 'Idempotency-Key: 8e03978e' -d '{"amount":1000}'
# 201 {"id":"6f1c…","amount":1000}

# Same key, different body: rejected
curl -X POST localhost:3000/api/payments -H 'Idempotency-Key: 8e03978e' -d '{"amount":5000}'
# 422 {"code":"FINGERPRINT_MISMATCH",…}
```

Requests without the header pass through untouched. Set `required: true` to reject them.
`memoryStore()` is for development and single-instance servers; pick a shared [store](#stores)
before you run more than one instance.

On startup the middleware warns that [`cacheKeyPrefix`](#cachekeyprefix) is not set. Set it
before production, unless only one user or tenant can ever send requests.

## Stores

| Store | Import | Lock | Best for |
| --- | --- | --- | --- |
| Memory | `hono-idempotency/stores/memory` | Atomic, one process | Development, single instance |
| Redis | `hono-idempotency/stores/redis` | Atomic (`SET NX EX`) | Node.js and serverless production |
| Cloudflare D1 | `hono-idempotency/stores/cloudflare-d1` | Atomic (`INSERT OR IGNORE`) | Workers, strong consistency |
| Durable Objects | `hono-idempotency/stores/durable-objects` | Atomic (single writer) | Workers, strong consistency |
| Cloudflare KV | `hono-idempotency/stores/cloudflare-kv` | Best effort (eventually consistent) | Workers, when a rare duplicate is acceptable |

Records live for 24 hours by default; every store takes a `ttl`. On Workers, import `env` to
create the store once, at the top level:

```ts
import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { idempotency } from "hono-idempotency";
import { d1Store } from "hono-idempotency/stores/cloudflare-d1";

const app = new Hono();

app.use(
	"/api/*",
	idempotency({
		store: d1Store({ database: env.IDEMPOTENCY_DB }),
		cacheKeyPrefix: (c) => c.get("userId") as string,
	}),
);
```

Redis takes a client from node-redis, ioredis or `@upstash/redis` as is:

```ts
import { idempotency } from "hono-idempotency";
import { redisStore } from "hono-idempotency/stores/redis";
import { createClient } from "redis";

const client = await createClient({ url: process.env.REDIS_URL }).connect();

app.use("/api/*", idempotency({ store: redisStore({ client }) }));
```

The [guide](docs/guide.md#stores) has the setup for every store, purging expired records, and
writing your own store.

## Options

```ts
import { idempotency } from "hono-idempotency";
import { memoryStore } from "hono-idempotency/stores/memory";

idempotency({
	store: memoryStore(),
	required: true, // 400 when the header is missing
	maxBodySize: 1024 * 1024, // 413 above 1 MiB
	cacheKeyPrefix: (c) => c.get("userId") as string, // isolate users
	skipRequest: (c) => c.req.path === "/api/health",
});
```

| Option | Default | What it does |
| --- | --- | --- |
| `store` | required | Where records live. See [Stores](#stores). |
| `headerName` | `"Idempotency-Key"` | Header that carries the key. |
| `key` | none | `(c) => string \| undefined`. Take the key from somewhere else, such as a webhook event ID. Replaces `headerName`. |
| `required` | `false` | Reject requests without a key with `400 MISSING_KEY`. |
| `methods` | `["POST", "PATCH"]` | Methods the middleware applies to. |
| `maxKeyLength` | `256` | Longest key, in UTF-8 bytes. |
| `maxBodySize` | none | Largest body in bytes, checked against `Content-Length` and counted while the body streams in. |
| `fingerprint` | SHA-256 of method, path, query string and body bytes | `(c) => string`. Decide what counts as "the same request". |
| `cacheKeyPrefix` | none | String or `(c) => string`. Namespace keys per user or tenant. See [below](#cachekeyprefix). |
| `dangerouslyAllowGlobalKeys` | `false` | Silence the warning about a missing `cacheKeyPrefix` in single-tenant apps. |
| `skipRequest` | none | `(c) => boolean`. Opt a request out. |
| `onError` | RFC 9457 response | `(error, c) => Response`. Build your own error response. |
| `onCacheHit` / `onCacheMiss` | none | `(key, c) => void`. Hooks for metrics and logs. Errors they throw are ignored. |

The [guide](docs/guide.md#options-in-detail) has an example for each option.

### cacheKeyPrefix

Keys are global by default, so two users who send the same `Idempotency-Key` would get each
other's stored responses. Scope keys to the authenticated user or tenant that your auth middleware
set. Never build the prefix from a header the client sends: a client can name another tenant and
read its stored responses.

```ts
import { idempotency } from "hono-idempotency";
import { memoryStore } from "hono-idempotency/stores/memory";

idempotency({
	store: memoryStore(),
	cacheKeyPrefix: (c) => c.get("userId") as string, // set by your auth middleware
});
```

Until `cacheKeyPrefix` is set, the middleware logs a warning when it is created. A single-tenant
app can silence it with `dangerouslyAllowGlobalKeys: true`.

## Error responses

Errors are [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) `application/problem+json` bodies
with a stable `code`:

| Status | `code` | When |
| --- | --- | --- |
| 400 | `MISSING_KEY` | `required: true` and no key |
| 400 | `KEY_TOO_LONG` | The key is longer than `maxKeyLength` |
| 409 | `CONFLICT` | A request with the same key is still running |
| 413 | `BODY_TOO_LARGE` | The body is larger than `maxBodySize` |
| 422 | `FINGERPRINT_MISMATCH` | The same key was used with a different request |

To change one response and keep the rest, return `problemResponse(error)` as the fallback:

```ts
import { idempotency, problemResponse } from "hono-idempotency";
import { memoryStore } from "hono-idempotency/stores/memory";

idempotency({
	store: memoryStore(),
	onError: (error, c) =>
		error.code === "CONFLICT" ? c.json({ retryAfter: 1 }, 409) : problemResponse(error),
});
```

When [hono-problem-details](https://github.com/paveg/hono-problem-details) is installed, it builds
these responses. Nothing to configure.

## Deduplicating webhooks

Webhook senders retry without an `Idempotency-Key`, but each delivery carries a stable ID. With
[hono-webhook-verify](https://github.com/paveg/hono-webhook-verify), use it as the key:

```ts
import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { idempotency } from "hono-idempotency";
import { d1Store } from "hono-idempotency/stores/cloudflare-d1";
import { webhookVerify, type WebhookVerifyVariables } from "hono-webhook-verify";
import { stripe } from "hono-webhook-verify/providers/stripe";

const app = new Hono<{ Variables: WebhookVerifyVariables }>();

app.post(
	"/webhooks/stripe",
	webhookVerify({ provider: stripe({ secret: env.STRIPE_WEBHOOK_SECRET }) }),
	idempotency({
		// Keep records as long as the sender retries: Stripe retries for up to 3 days.
		store: d1Store({ database: env.IDEMPOTENCY_DB, ttl: 3 * 24 * 60 * 60 }),
		cacheKeyPrefix: "stripe",
		key: (c) => c.get("webhookId"),
	}),
	(c) => c.json({ received: true }), // runs once per event
);
```

## Reading the key in a handler

The key is on the context as `idempotencyKey`. Add `IdempotencyEnv` to your app's type and it is
typed in handlers and in Hono's [RPC client](https://hono.dev/docs/guides/rpc):

```ts
import { Hono } from "hono";
import { idempotency, type IdempotencyEnv } from "hono-idempotency";
import { memoryStore } from "hono-idempotency/stores/memory";

const app = new Hono<IdempotencyEnv>()
	.use("/api/*", idempotency({ store: memoryStore() }))
	.post("/api/payments", (c) => c.json({ key: c.get("idempotencyKey") })); // string | undefined
```

## The Hono family

| Package | What it does |
| --- | --- |
| [hono-problem-details](https://github.com/paveg/hono-problem-details) | RFC 9457 error responses |
| **hono-idempotency** | Stripe-style `Idempotency-Key` handling (this package) |
| [hono-webhook-verify](https://github.com/paveg/hono-webhook-verify) | Webhook signature checks for Stripe, GitHub, Slack and more |
| [hono-cf-access](https://github.com/paveg/hono-cf-access) | Country and ASN blocking and maintenance mode on Cloudflare Workers |

## Documentation

- [Guide](docs/guide.md): every store, every option, purging, custom stores
- [Architecture decision records](docs/adr/): why only 2xx is stored, how locking works, and more
- [llms.txt](llms.txt): a short reference for AI coding assistants
- [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md)

## License

[MIT](LICENSE)
