---
"hono-idempotency": patch
---

Security (GHSA-67vj-85vr-23jm): `maxBodySize` now meters the request body as it streams in and stops reading at the limit. Before, a chunked body with no `Content-Length` was buffered in full before the size check, so the limit did not bound memory. A `maxBodySize` that is not a non-negative number now throws.
