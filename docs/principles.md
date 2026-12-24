# Principles

How to choose when a change to hono-idempotency could go two ways. Read it before you add an option,
an export or a dependency, or answer a feature request. The code and the [ADRs](adr/) decide the
details, and win where they disagree with this page.

## Who it is for

**An app developer whose handler must not run twice,** usually because it takes money or places an
order. They copy the quick start to Workers, Deno, Bun or Node.js and upgrade without reading much.
What they did not read must not hurt them.

The next reader is the client that retries. It has to know whether to send the request again.

## What we choose first

When two of these pull apart, the earlier one wins.

1. **Never run again after a success when the store can prevent it, and never show one user
   another's response.** `lock()` is the one place that decides who runs (ADR 0003). If `lock()`
   throws or returns `false`, the handler does not run.
2. **Say what is not safe yet.** Where a default is the convenient one, warn or write it down, as we
   do for a missing `cacheKeyPrefix`, for KV's best-effort lock and for `maxBodySize`.
3. **The IETF draft, then Stripe's behavior.** Where we differ on purpose, an ADR says why. Only 2xx
   responses are stored, so a failure can be retried (ADR 0001).
4. **An upgrade is boring.** New behavior is opt-in and the default response stays the same. When
   that is not possible, it is a breaking change, and its changeset says what to change.
5. **Small, and runs anywhere Hono runs.** Web Crypto only, and `hono` is the only required peer.
   Every option and export is something to keep working for years.

## Before you add an option or an export

Stop at the first answer that works.

1. **A recipe.** If `key`, `fingerprint`, `skipRequest`, `onError` or a hook does it in a few lines,
   write it in `docs/guide.md`. Logging replays is one line in `onCacheHit`.
2. **A store.** Another backend is an `IdempotencyStore`, and an adapter for a common one is
   welcome. Its `lock()` must be atomic, or the README says that it is not.
3. **An option,** when no recipe can do it. Check a new one when the middleware or the store is
   created and throw there, not on a request. Do not convert a wrong value: units differ between
   stores.
4. **A new export,** when several people ask for the same thing.

When a recipe answers someone else's request, show it in the issue and invite a docs pull request.

## What we do not build

| Not this                        | Because                                                                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Runtime dependencies            | The app passes in its own Redis client or Cloudflare binding                                                                   |
| Storing failures by default     | A retry after an outage would get the outage again (ADR 0001). An opt-in is still open in #178, so do not settle it in passing |
| A promise the store cannot keep | Consistency is only as strong as the backend (ADR 0003)                                                                        |
| Our own error format            | Errors are RFC 9457 with a stable `code` (ADR 0002)                                                                            |

## Errors and hooks

- `code` is public API: adding one is a feature, renaming one is breaking (ADR 0002).
- **A hook that throws must not break the request.** `onCacheHit` and `onCacheMiss` watch; they do
  not decide.
- **A record that cannot be read must not crash the request** (ADR 0005).

## When something is wrong

- **Look for the same mistake in all five stores,** not only the one it was reported in.
- A security problem goes through the private report in `SECURITY.md`. Say nothing in a public
  issue, pull request or commit before the fix is released.

## Words

- The README is for someone who has not decided yet: the problem, a quick start that runs, the
  options. Everything longer goes in the guide.
- Issues, reviews and pull requests are in English, and short.
