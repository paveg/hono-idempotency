---
"hono-idempotency": minor
---

Harden key handling and stored bodies:

- The default fingerprint covers the query string and the raw body bytes. Reusing a key with a different query string, or with a different binary body, is now a 422 fingerprint mismatch. Fingerprints of requests with no query string and a UTF-8 body are unchanged.
- Binary request bodies reach the handler unchanged, and binary responses are returned and replayed byte for byte (stored as base64 with `bodyEncoding: "base64"`; text responses are stored as before).
- A 2xx response whose body fails to read releases the key instead of leaving it locked for the TTL.
- `methods` is matched case-insensitively, so `["post"]` no longer disables the middleware.
- `d1Store` takes over an expired row that `purge()` has not removed yet, instead of answering 409 for that key until the next purge.
- The README and guide build `cacheKeyPrefix` from the authenticated user instead of a client-sent `X-Tenant-Id` header.
