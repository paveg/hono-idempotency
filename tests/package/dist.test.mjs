// Needs `pnpm build`. Loads the published entry points (CJS and ESM) by package name and runs real
// requests through each: the vitest suite imports src, so it cannot see a packaging mistake.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

import { Hono } from "hono";

const require = createRequire(import.meta.url);
const loaders = {
	cjs: async (subpath) => require(`hono-idempotency${subpath}`),
	esm: async (subpath) => import(`hono-idempotency${subpath}`),
};

const STORES = [
	["/stores/memory", "memoryStore"],
	["/stores/redis", "redisStore"],
	["/stores/cloudflare-kv", "kvStore"],
	["/stores/cloudflare-d1", "d1Store"],
	["/stores/durable-objects", "durableObjectStore"],
];

for (const [format, load] of Object.entries(loaders)) {
	describe(`${format}: the built package`, () => {
		test("exports a store factory from every store subpath", async () => {
			for (const [subpath, name] of STORES) {
				assert.equal(typeof (await load(subpath))[name], "function", `${subpath} ${name}`);
			}
		});

		test("replays a repeated key, then answers 422 when the body changes", async () => {
			const { idempotency } = await load("");
			const { memoryStore } = await load("/stores/memory");
			const app = new Hono();
			let calls = 0;
			app.use("/orders", idempotency({ store: memoryStore() }));
			app.post("/orders", (c) => c.json({ calls: ++calls }, 201));
			const post = (body) =>
				app.request("/orders", {
					method: "POST",
					headers: { "Idempotency-Key": "k1" },
					body,
				});

			const first = await post("a");
			assert.equal(first.status, 201);
			assert.deepEqual(await first.json(), { calls: 1 });

			const replay = await post("a");
			assert.equal(replay.status, 201);
			assert.equal(replay.headers.get("Idempotency-Replayed"), "true");
			assert.deepEqual(await replay.json(), { calls: 1 });

			const mismatch = await post("b");
			assert.equal(mismatch.status, 422);
			assert.match(mismatch.headers.get("Content-Type"), /^application\/problem\+json/);
			assert.equal((await mismatch.json()).code, "FINGERPRINT_MISMATCH");
		});
	});
}
