---
"hono-idempotency": patch
---

No breaking changes. Build tooling moves to tsup 9, so the published `.js` and `.cjs` files are byte-identical to the previous release and only the type declarations are reshaped: type-only exports are emitted as `export type { … }`, and subpath declarations import shared types from `../index`. The shared declaration chunk is renamed (`types-CI-upMvQ` → `types-CLtBHiFL`); it is internal and not part of `exports`. The exported names and types are unchanged, and `attw` reports no resolution problems. Releases are tagged on GitHub again (changesets/action v2).
