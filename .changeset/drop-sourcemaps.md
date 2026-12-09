---
"hono-idempotency": patch
---

No breaking changes. The package no longer ships `.js.map` / `.cjs.map` source maps, matching hono-problem-details. The install shrinks from 202.3 kB to 87.9 kB unpacked, 39.6 kB to 24.2 kB packed. The JavaScript that apps bundle is byte-for-byte the same apart from the removed `//# sourceMappingURL` comments.
