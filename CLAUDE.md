# CLAUDE.md

## Project

Stripe-style Idempotency-Key middleware for Hono (v0.8.0). IETF draft-ietf-httpapi-idempotency-key-header compliant.

## Commands

- `pnpm test` — Run tests (vitest, 194 tests across 9 files)
- `pnpm build` — Build ESM + CJS (tsup)
- `pnpm lint` — oxlint + oxfmt check (.oxlintrc.json, .oxfmtrc.json)
- `pnpm lint:fix` — Auto-fix lint issues
- `pnpm format` — Format code
- `pnpm typecheck` — Type check (tsc --noEmit)
- `pnpm check:readme` — Type-check every ```ts example in README.md and docs/guide.md against src/ (globals and stubs for external modules in scripts/readme-env.d.ts; mark a fence `ts no-check` to skip) and check the README's Hono/Node ranges match package.json. Runs in CI
- `pnpm test:dist` — After build: real requests through the CJS and ESM builds (tests/package). Runs in CI
- `pnpm mutation` — mutator mutation testing (mizchi/mutator, Vitest 5, type-checked mutants, needs Node 24+); CI breaks below 95%
- `pnpm release` — Build + changeset publish

## Architecture

- `src/middleware.ts` — Core middleware (method filter, skipRequest, key validation, fingerprint, cacheKeyPrefix, lock/complete/delete flow, onError)
- `src/stores/` — Store adapters (all production-ready: `memory.ts`, `redis.ts`, `cloudflare-kv.ts`, `cloudflare-d1.ts`, `durable-objects.ts`)
- `src/stores/types.ts` — `IdempotencyStore` interface (`get/lock/complete/delete/purge`)
- `src/errors.ts` — RFC 9457 Problem Details with `IdempotencyErrorCode` (`MISSING_KEY | KEY_TOO_LONG | BODY_TOO_LARGE | FINGERPRINT_MISMATCH | CONFLICT`)
- `src/fingerprint.ts` — SHA-256 fingerprint via Web Crypto API
- `src/types.ts` — `IdempotencyOptions`, `IdempotencyEnv`, `IdempotencyRecord`, `StoredResponse`
- Store key format: `${encodeURIComponent(prefix)}:${method}:${path}:${encodeURIComponent(key)}` (prefix omitted when not set)

### Middleware options

| Option | Type | Description |
|--------|------|-------------|
| `store` | `IdempotencyStore` | Required. Storage backend |
| `headerName` | `string` | Header name (default: `Idempotency-Key`) |
| `key` | `(c: Context) => string \| undefined \| Promise<string \| undefined>` | Custom key extractor; overrides `headerName` (e.g. webhook event IDs) |
| `fingerprint` | `(c: Context) => string \| Promise<string>` | Custom fingerprint (default: SHA-256 of method+path+body) |
| `required` | `boolean` | Require key on all requests (default: `false`) |
| `methods` | `string[]` | HTTP methods to apply (default: `["POST", "PATCH"]`) |
| `maxKeyLength` | `number` | Max key byte length in UTF-8 (default: 256) |
| `maxBodySize` | `number` | Max request body size in bytes. Pre-checked via Content-Length, then metered while the body streams in (reading stops at the limit) |
| `skipRequest` | `(c: Context) => boolean \| Promise<boolean>` | Per-request opt-out |
| `onError` | `(error: ProblemDetail, c: Context) => Response \| Promise<Response>` | Custom error response |
| `cacheKeyPrefix` | `string \| ((c: Context) => string \| Promise<string>)` | Multi-tenant key prefix |
| `onCacheHit` | `(key: string, c: Context) => void \| Promise<void>` | Called when replaying cached response |
| `onCacheMiss` | `(key: string, c: Context) => void \| Promise<void>` | Called when processing new request (lock acquired) |

### Store implementations

| Store | TTL | `purge()` | Notes |
|-------|-----|-----------|-------|
| `memoryStore` | In-process sweep on `lock()` + `get()` (ms) | Sweeps expired entries, returns count | `maxSize` FIFO eviction (skips processing) |
| `redisStore` | Redis `EX` from `createdAt` (seconds) | No-op, returns 0 | Atomic `SET NX EX`; takes ioredis (detected by `call()`, SET sent through `call()`), node-redis (`{ NX, EX }`) or @upstash/redis (`{ nx, ex }`, may return parsed objects) as is. tests/stores/redis-clients.test.ts runs the real clients against an in-process RESP/REST fake |
| `kvStore` | KV `expirationTtl` from `createdAt` (seconds) | No-op, returns 0 | Best-effort race detection via `lockId` read-back |
| `d1Store` | SQL `WHERE created_at < ?` filter (seconds) | `DELETE WHERE created_at < ?`, returns count | Table name regex-validated |
| `durableObjectStore` | `createdAt` threshold + lazy-delete on `get()` (ms) | `list()` + filter + `delete()`, returns count | DO single-writer guarantees lock atomicity |

## Conventions

- [docs/principles.md](docs/principles.md): read before adding an option, an export or a dependency, or answering a feature request
- Package manager: pnpm (not npm)
- Formatter/linter: oxfmt (tabs, double quotes, semicolons, line width 100, sorted imports) + oxlint (--deny-warnings)
- Pre-commit hook: lefthook runs oxlint and `oxfmt --check` on staged files
- Tests: vitest with v8 coverage (100% coverage target)
- TDD: write tests first, then implementation
- Error responses: RFC 9457 `application/problem+json` with `code` field
- Non-2xx responses are NOT cached (Stripe pattern — allows client retry)
- Versioning: changesets (`pnpm changeset`)
- GitHub comments and code comments in English
- Security review before creating PRs
