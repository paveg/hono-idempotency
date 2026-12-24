---
"hono-idempotency": patch
---

No breaking changes.

- A handler that answered with 204 or 205 got a 500 after it had run, and so did every retry. Both now go out as sent and are replayed.
- `durableObjectStore().purge()` deleted any value in the object with an old numeric `createdAt`, including the app's own, and threw on a stored `null`. It now touches only idempotency records.
- Storing and replaying a binary response is faster: replaying 5 MB took about 330 ms and now takes about 20 ms on Node.js 22.
