---
"hono-idempotency": patch
---

No breaking changes. Fix `redisStore` with ioredis and `@upstash/redis`. It sent node-redis-style `{ NX, EX }` options to every client: ioredis rejected every lock with a Redis syntax error, and `@upstash/redis` ignored the options, so locks were plain `SET`s without `NX` or expiry and concurrent requests were not protected. With Upstash's default automatic deserialization, stored records were also never replayed. The store now sends `SET key value EX ttl NX` in each client's own format (ioredis is recognized by its `call()` method) and accepts records that the client has already parsed. `RedisStoreOptions.client` now takes the new `RedisStoreClient` union, so ioredis `Redis` and `Cluster`, node-redis and `@upstash/redis` clients type-check without adapters. `RedisClientLike` stays the same interface; `IORedisClientLike`, `UpstashRedisClientLike` and `RedisStoreClient` are new type exports.
