---
"hono-idempotency": minor
---

No breaking changes. Add a `key` option that takes the idempotency key from a function instead of a request header. When set, `headerName` is ignored; `required`, `maxKeyLength` and the fingerprint check apply to the returned key. This lets webhook endpoints deduplicate redeliveries by event ID (for example Stripe's `event.id`), since webhook senders do not send an `Idempotency-Key` header.

A numeric key from the function is used as its decimal string, and any other non-string value is treated as no key. Keys and `cacheKeyPrefix` values with lone UTF-16 surrogates are now encoded without throwing (previously a prefix like this caused a 500).
