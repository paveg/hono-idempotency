# hono-idempotency

## 0.11.1

### Patch Changes

- [#240](https://github.com/paveg/hono-idempotency/pull/240) [`082d629`](https://github.com/paveg/hono-idempotency/commit/082d629ce36686b1fd3397efea7b07a4a27c749e) Thanks [@paveg](https://github.com/paveg)! - No breaking changes.
  
  - A handler that answered with 204 or 205 got a 500 after it had run, and so did every retry. Both now go out as sent and are replayed.
  - `durableObjectStore().purge()` deleted any value in the object with an old numeric `createdAt`, including the app's own, and threw on a stored `null`. It now touches only idempotency records.
  - Storing and replaying a binary response is faster: replaying 5 MB took about 330 ms and now takes about 20 ms on Node.js 22.

## 0.11.0

### Minor Changes

- [#235](https://github.com/paveg/hono-idempotency/pull/235) [`3211b28`](https://github.com/paveg/hono-idempotency/commit/3211b2883811272a0a0f3ee48b3f4a5222b4acda) Thanks [@paveg](https://github.com/paveg)! - Harden key handling and stored bodies:
  
  - The default fingerprint covers the query string and the raw body bytes. Reusing a key with a different query string, or with a different binary body, is now a 422 fingerprint mismatch. Fingerprints of requests with no query string and a UTF-8 body are unchanged.
  - Binary request bodies reach the handler unchanged, and binary responses are returned and replayed byte for byte (stored as base64 with `bodyEncoding: "base64"`; text responses are stored as before).
  - A 2xx response whose body fails to read releases the key instead of leaving it locked for the TTL.
  - `methods` is matched case-insensitively, so `["post"]` no longer disables the middleware.
  - `d1Store` takes over an expired row that `purge()` has not removed yet, instead of answering 409 for that key until the next purge.
  - The README and guide build `cacheKeyPrefix` from the authenticated user instead of a client-sent `X-Tenant-Id` header.

## 0.10.4

### Patch Changes

- [`632813b`](https://github.com/paveg/hono-idempotency/commit/632813b3a8de5cd4b30c03de3169ed78d953d2ca) Thanks [@paveg](https://github.com/paveg)! - Security (GHSA-67vj-85vr-23jm): `maxBodySize` now meters the request body as it streams in and stops reading at the limit. Before, a chunked body with no `Content-Length` was buffered in full before the size check, so the limit did not bound memory. A `maxBodySize` that is not a non-negative number now throws.

## 0.10.3

### Patch Changes

- [#225](https://github.com/paveg/hono-idempotency/pull/225) [`f5741c3`](https://github.com/paveg/hono-idempotency/commit/f5741c3aa99efbcbb2784ffdd6e4946320a33369) Thanks [@paveg](https://github.com/paveg)! - No breaking changes. The package no longer ships `.js.map` / `.cjs.map` source maps, matching hono-problem-details. The install shrinks from 202.3 kB to 87.9 kB unpacked, 39.6 kB to 24.2 kB packed. The JavaScript that apps bundle is byte-for-byte the same apart from the removed `//# sourceMappingURL` comments.

## 0.10.2

### Patch Changes

- [#222](https://github.com/paveg/hono-idempotency/pull/222) [`b725de3`](https://github.com/paveg/hono-idempotency/commit/b725de39dfd093ef250c85b57fad502f6a2b11dc) Thanks [@paveg](https://github.com/paveg)! - No breaking changes. Hono 5.0.0 is supported: the existing peer range `hono >=4.13.7` already admits it, and CI now tests against `hono@^5` instead of the 5.0.0 release candidate.

## 0.10.1

### Patch Changes

- [#219](https://github.com/paveg/hono-idempotency/pull/219) [`9bf1289`](https://github.com/paveg/hono-idempotency/commit/9bf128967c06aa1f294cf108f53c90d7a1fdca75) Thanks [@paveg](https://github.com/paveg)! - No breaking changes. Fix `redisStore` with ioredis and `@upstash/redis`. It sent node-redis-style `{ NX, EX }` options to every client: ioredis rejected every lock with a Redis syntax error, and `@upstash/redis` ignored the options, so locks were plain `SET`s without `NX` or expiry and concurrent requests were not protected. With Upstash's default automatic deserialization, stored records were also never replayed. The store now sends `SET key value EX ttl NX` in each client's own format (ioredis is recognized by its `call()` method and driven through it) and accepts records that the client has already parsed, or returned as Buffers. A new `redisStore` overload takes ioredis `Redis` and `Cluster` and `@upstash/redis` clients without adapters. `RedisStoreOptions` and `RedisClientLike` are unchanged, so existing hand-written clients, including ones written inline, keep compiling. `IORedisClientLike`, `UpstashRedisClientLike`, `RedisStoreClient` and `RedisStoreClientOptions` are new type exports.

## 0.10.0

### Minor Changes

- [#212](https://github.com/paveg/hono-idempotency/pull/212) [`b7da072`](https://github.com/paveg/hono-idempotency/commit/b7da07219e9b6affd69ecd9460b39d5f4b6115ab) Thanks [@paveg](https://github.com/paveg)! - No breaking changes. Add a `key` option that takes the idempotency key from a function instead of a request header. When set, `headerName` is ignored; `required`, `maxKeyLength` and the fingerprint check apply to the returned key. This lets webhook endpoints deduplicate redeliveries by event ID (for example Stripe's `event.id`), since webhook senders do not send an `Idempotency-Key` header.
  
  A numeric key from the function is used as its decimal string, and any other non-string value is treated as no key. Keys and `cacheKeyPrefix` values with lone UTF-16 surrogates are now encoded without throwing (previously a prefix like this caused a 500).

## 0.9.2

### Patch Changes

- [#208](https://github.com/paveg/hono-idempotency/pull/208) [`c42f5ff`](https://github.com/paveg/hono-idempotency/commit/c42f5ffc24d37a1179cd06f4b6b2ba998115e096) Thanks [@paveg](https://github.com/paveg)! - No breaking changes. Build tooling moves to tsup 9, so the published `.js` and `.cjs` files are byte-identical to the previous release and only the type declarations are reshaped: type-only exports are emitted as `export type { … }`, and subpath declarations import shared types from `../index`. The shared declaration chunk is renamed (`types-CI-upMvQ` → `types-CLtBHiFL`); it is internal and not part of `exports`. The exported names and types are unchanged, and `attw` reports no resolution problems. Releases are tagged on GitHub again (changesets/action v2).

## 0.9.1

### Patch Changes

- [#161](https://github.com/paveg/hono-idempotency/pull/161) [`d81f0bd`](https://github.com/paveg/hono-idempotency/commit/d81f0bd69ef6cdbf68c7d4562469dcb270560e6e) Thanks [@paveg](https://github.com/paveg)! - Internal cleanup from the Biome 2 migration: removed unused type-only imports in four store adapters and reordered module exports. No behavioral change, but bundle module ordering in `dist` differs from the previous release.

- [#163](https://github.com/paveg/hono-idempotency/pull/163) [`c1a83b9`](https://github.com/paveg/hono-idempotency/commit/c1a83b9a361898a9bac3c8a272789c8624e4b92a) Thanks [@paveg](https://github.com/paveg)! - Harden store adapters against corrupt data and failing writes: `kvStore` now treats corrupt JSON in KV as a cache miss instead of throwing (`get`/`lock`/`complete` and the lock read-back), and `durableObjectStore.complete()` no longer propagates a `storage.put()` failure — the response is served uncached so the client can retry with the same key.

## 0.9.0

### Minor Changes

- [#130](https://github.com/paveg/hono-idempotency/pull/130) [`3976dd8`](https://github.com/paveg/hono-idempotency/commit/3976dd8987f4b03b12ce18b55f6d8b19efd020d6) Thanks [@paveg](https://github.com/paveg)! - Add multi-tenant safety warning. When `cacheKeyPrefix` is not configured and `methods` includes a state-mutating verb (POST/PATCH/PUT/DELETE), the middleware now emits a one-time `console.warn` at factory construction time pointing to the recommended fix.

  Set the new `dangerouslyAllowGlobalKeys: true` option to acknowledge a single-tenant deployment and silence the warning. Existing behaviour is unchanged for users who already set `cacheKeyPrefix`.

  Closes #126.

- [#133](https://github.com/paveg/hono-idempotency/pull/133) [`6dfd89e`](https://github.com/paveg/hono-idempotency/commit/6dfd89eab6e9b2f30e1801d827b293667d8b8ed8) Thanks [@paveg](https://github.com/paveg)! - Drop Node.js 20 support. Minimum supported Node.js version is now 22.

  Node.js 20 reached end-of-life on 2026-04-30. CI is now tested on Node 22 and 24 only, and `package.json` declares `engines.node: ">=22"`. The published bundle does not use any 22-only Node APIs, but the supported range now reflects what is actually tested.

  Users on Node 20 should upgrade to Node 22 (the current LTS).

## 0.8.4

### Patch Changes

- [#123](https://github.com/paveg/hono-idempotency/pull/123) [`347cb01`](https://github.com/paveg/hono-idempotency/commit/347cb01f5dd863c9d0709ec2654ff1771cfce78d) Thanks [@paveg](https://github.com/paveg)! - Bump development dependencies to resolve Dependabot alerts (vite 7.3.2, rollup 4.60.1, picomatch 2.3.2/4.0.4, minimatch 9.0.9, hono 4.12.14). Only devDependencies are affected; published runtime code is unchanged.

## 0.8.3

### Patch Changes

- [#119](https://github.com/paveg/hono-idempotency/pull/119) [`74c7030`](https://github.com/paveg/hono-idempotency/commit/74c7030ff70924f611aa0b94820a5114571d0e3b) Thanks [@paveg](https://github.com/paveg)! - ### Security

  - Use constant-time XOR comparison for fingerprint matching to prevent timing side-channel attacks
  - Exclude `content-length` and `transfer-encoding` from stored response headers to prevent HTTP framing mismatches on replay
  - Use `Number.isInteger()` in `clampHttpStatus` to reject non-integer status codes
  - Add `charset=utf-8` to `application/problem+json` Content-Type per RFC 9457 §6.1
  - Clarify `maxBodySize` scope in JSDoc (only applies when Idempotency-Key header is present)

  ### Performance

  - Defer request body consumption until after `store.get()` so 409 Conflict returns without reading the body
  - Throttle memory store sweep to interval-based execution (`sweepInterval` option, default 60s) instead of per-`lock()` full Map scan

## 0.8.2

### Patch Changes

- [#114](https://github.com/paveg/hono-idempotency/pull/114) [`1b23988`](https://github.com/paveg/hono-idempotency/commit/1b23988147465fa6ec8b0291729876f013b25816) Thanks [@paveg](https://github.com/paveg)! - fix: add typesVersions for moduleResolution "node" compatibility

## 0.8.1

### Patch Changes

- Guard JSON.parse in store complete/get methods and extract hardcoded string literals as named constants

## 0.8.0

### Minor Changes

- [#105](https://github.com/paveg/hono-idempotency/pull/105) [`0a0ce02`](https://github.com/paveg/hono-idempotency/commit/0a0ce02a43dd4a3c07110b38d4a1843a2c457faf) Thanks [@paveg](https://github.com/paveg)! - Guard JSON.stringify in all store adapters, add clampHttpStatus helper, validate Response status

  - Wrap `JSON.stringify` in try/catch across redis, cloudflare-kv, cloudflare-d1 stores (lock returns false, complete is no-op on failure)
  - Add `clampHttpStatus` helper (exported) to validate HTTP status codes (200-599, else 500)
  - Apply status clamping in `problemResponse()` and `replayResponse()` to prevent RangeError
  - `problemResponse()` falls back to 500 when JSON.stringify fails
  - Enforce `maxBodySize` against actual body bytes, not just Content-Length header
  - memoryStore FIFO eviction now skips processing records
  - Redis and KV `complete()` preserves TTL from creation time
  - KV `lock()` uses lockId for reliable read-back verification
  - Delete corrupt completed records (no response) instead of returning 409
  - Validate key byte length (UTF-8), guard JSON.parse in redis get(), lazy-delete expired DO records
  - Update hono-problem-details to 0.1.4

## 0.7.2

### Patch Changes

- [#86](https://github.com/paveg/hono-idempotency/pull/86) [`4a3492c`](https://github.com/paveg/hono-idempotency/commit/4a3492c310f7bd0d609b97ab1560c5fcd858bb81) Thanks [@paveg](https://github.com/paveg)! - Add KV Store lock race detection, fix invalid test status, export IdempotencyErrors and store option types

## 0.7.1

### Patch Changes

- [#81](https://github.com/paveg/hono-idempotency/pull/81) [`1858525`](https://github.com/paveg/hono-idempotency/commit/18585258d0fbd3f4cd5343e2c3a2af6f2a88dc9c) Thanks [@paveg](https://github.com/paveg)! - Add maxBodySize option to prevent DoS via large request bodies

## 0.7.0

### Minor Changes

- [#72](https://github.com/paveg/hono-idempotency/pull/72) [`788aeeb`](https://github.com/paveg/hono-idempotency/commit/788aeeb27a5a81d37e96a1a77186681451fd955e) Thanks [@paveg](https://github.com/paveg)! - Add hono-problem-details as optional peerDependency with runtime fallback

  - Declare `hono-problem-details` as optional peerDependency
  - When installed: error responses use `problemDetails().getResponse()` from hono-problem-details
  - When not installed: falls back to existing self-contained implementation
  - Detection is lazy (first error path only) — no overhead on happy path
  - Public API (`problemResponse`, `ProblemDetail`, `IdempotencyErrors`) unchanged

## 0.6.0

### Minor Changes

- [`dd2334a`](https://github.com/paveg/hono-idempotency/commit/dd2334a4257d2bd5835a720c6b7e216c766beb15) Thanks [@paveg](https://github.com/paveg)! - Add Redis store adapter (`redisStore`) and Durable Objects store adapter (`durableObjectStore`)

  - **Redis**: Atomic locking via `SET NX EX`, compatible with ioredis, node-redis, and @upstash/redis
  - **Durable Objects**: Leverages DO single-writer model for guaranteed lock atomicity
  - Add Typed RPC Client documentation for `IdempotencyEnv` with `hc<AppType>`

## 0.5.1

### Patch Changes

- [`9928b0d`](https://github.com/paveg/hono-idempotency/commit/9928b0d070e2927b9180f9996cd2ada26fade989) Thanks [@paveg](https://github.com/paveg)! - Export `MemoryStoreOptions` type for API consistency, add `sideEffects: false` for tree-shaking, and add `isolatedModules` for esbuild compatibility

## 0.5.0

### Minor Changes

- [#43](https://github.com/paveg/hono-idempotency/pull/43) [`2927185`](https://github.com/paveg/hono-idempotency/commit/29271857862475f4350c50d1016cc6a1922c400c) Thanks [@paveg](https://github.com/paveg)! - Export `problemResponse` for selective `onError` customization, add store selection guide, and improve JSDoc

## 0.4.0

### Minor Changes

- [#33](https://github.com/paveg/hono-idempotency/pull/33) [`e7b92de`](https://github.com/paveg/hono-idempotency/commit/e7b92debff8630df7121b3a58c6cece4e753301a) Thanks [@paveg](https://github.com/paveg)! - Add store.purge() for expired record cleanup, error codes on ProblemDetail, and docs improvements

## 0.3.0

### Minor Changes

- [#28](https://github.com/paveg/hono-idempotency/pull/28) [`ce6e957`](https://github.com/paveg/hono-idempotency/commit/ce6e95771ee3dd0ccec262a00b5b58efe2aba0d6) Thanks [@paveg](https://github.com/paveg)! - Add `maxSize` option to memory store, fix `IdempotencyEnv` type safety, export `MemoryStore` type

## 0.2.1

### Patch Changes

- [#20](https://github.com/paveg/hono-idempotency/pull/20) [`374ad55`](https://github.com/paveg/hono-idempotency/commit/374ad557639a5712786ac6fe7b36ae4d984a3d9e) Thanks [@paveg](https://github.com/paveg)! - Add TTL support and table name validation to D1 store

## 0.2.0

### Minor Changes

- [#15](https://github.com/paveg/hono-idempotency/pull/15) [`6662fb2`](https://github.com/paveg/hono-idempotency/commit/6662fb2957d478b07c2f530b08df2993139ca615) Thanks [@paveg](https://github.com/paveg)! - Add Cloudflare KV and D1 store implementations, memory store GC, CI coverage enforcement

## 0.1.1

### Patch Changes

- [`322bab8`](https://github.com/paveg/hono-idempotency/commit/322bab82be6c86e3c50cf6ce84aec9920fd61316) Thanks [@paveg](https://github.com/paveg)! - Fix release workflow: restore NPM_TOKEN auth, auto-format Version PR with biome

## 0.1.0

### Minor Changes

- [`2b73a76`](https://github.com/paveg/hono-idempotency/commit/2b73a76dd8a1bc10bb4cc30eb10e27106d7d1c67) Thanks [@paveg](https://github.com/paveg)! - Add `skipRequest`, `cacheKeyPrefix`, and `onError` middleware options

  - **`skipRequest`**: Per-request opt-out from idempotency (e.g., health checks)
  - **`cacheKeyPrefix`**: Multi-tenant key isolation via static string or dynamic function
  - **`onError`**: Custom error response handling with access to `ProblemDetail`
