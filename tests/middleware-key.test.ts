import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import { idempotency } from "../src/middleware.js";
import { memoryStore } from "../src/stores/memory.js";
import type { IdempotencyOptions } from "../src/types.js";

type KeyFn = NonNullable<IdempotencyOptions["key"]>;

function createApp(key: KeyFn, options: Partial<IdempotencyOptions> = {}) {
	const store = memoryStore();
	const app = new Hono();
	let calls = 0;

	app.use("/hooks/*", idempotency({ dangerouslyAllowGlobalKeys: true, store, key, ...options }));
	app.post("/hooks/event", (c) => {
		calls++;
		return c.json({ received: true, calls });
	});

	return { app, store, calls: () => calls };
}

const post = (app: Hono, body: unknown, headers: Record<string, string> = {}) =>
	app.request("/hooks/event", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify(body),
	});

describe("key option", () => {
	it("K1: takes the key from the function and replays a redelivered request", async () => {
		const { app, calls } = createApp(async (c) => {
			const body = await c.req.json<{ id: string }>();
			return body.id;
		});

		const res1 = await post(app, { id: "evt_1", type: "checkout.session.completed" });
		const res2 = await post(app, { id: "evt_1", type: "checkout.session.completed" });

		expect(res1.status).toBe(200);
		expect(res2.status).toBe(200);
		expect(res2.headers.get("Idempotency-Replayed")).toBe("true");
		expect(await res2.json()).toEqual({ received: true, calls: 1 });
		expect(calls()).toBe(1);
	});

	it("K2: processes requests with different keys separately", async () => {
		const { app, calls } = createApp(async (c) => (await c.req.json<{ id: string }>()).id);

		await post(app, { id: "evt_1" });
		await post(app, { id: "evt_2" });

		expect(calls()).toBe(2);
	});

	it("K3: ignores the header when the key function is set", async () => {
		const { app, calls } = createApp(() => "from-function");

		await post(app, { n: 1 }, { "Idempotency-Key": "header-a" });
		const res2 = await post(app, { n: 1 }, { "Idempotency-Key": "header-b" });

		expect(res2.headers.get("Idempotency-Replayed")).toBe("true");
		expect(calls()).toBe(1);
	});

	it("K4: passes through when the function returns undefined", async () => {
		const { app, calls } = createApp(() => undefined);

		await post(app, { id: "evt_1" });
		await post(app, { id: "evt_1" });

		expect(calls()).toBe(2);
	});

	it("K5: treats an empty string as a missing key", async () => {
		const { app, calls } = createApp(() => "");

		await post(app, { id: "evt_1" });
		await post(app, { id: "evt_1" });

		expect(calls()).toBe(2);
	});

	it("K6: returns MISSING_KEY when required and the function returns undefined", async () => {
		const { app, calls } = createApp(() => undefined, { required: true });

		const res = await post(app, { id: "evt_1" });

		expect(res.status).toBe(400);
		expect((await res.json()).code).toBe("MISSING_KEY");
		expect(calls()).toBe(0);
	});

	it("K7: applies maxKeyLength to the returned key", async () => {
		const { app, calls } = createApp(() => "x".repeat(11), { maxKeyLength: 10 });

		const res = await post(app, { id: "evt_1" });

		expect(res.status).toBe(400);
		expect((await res.json()).code).toBe("KEY_TOO_LONG");
		expect(calls()).toBe(0);
	});

	it("K8: rejects a reused key with a different body (fingerprint still applies)", async () => {
		const { app, calls } = createApp(() => "evt_1");

		await post(app, { amount: 1 });
		const res = await post(app, { amount: 2 });

		expect(res.status).toBe(422);
		expect((await res.json()).code).toBe("FINGERPRINT_MISMATCH");
		expect(calls()).toBe(1);
	});

	it("K10: handles a key with a lone surrogate without throwing", async () => {
		const { app, calls } = createApp(async (c) => (await c.req.json<{ id: string }>()).id);
		const body = '{"id":"evt_\\ud800"}';
		const send = () =>
			app.request("/hooks/event", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body,
			});

		const res1 = await send();
		const res2 = await send();

		expect(res1.status).toBe(200);
		expect(res2.headers.get("Idempotency-Replayed")).toBe("true");
		expect(calls()).toBe(1);
	});

	it("K10b: handles a lone high surrogate followed by an ordinary character", async () => {
		const keys = ["evt_\uD800x", "evt_\uD800y"];
		let i = 0;
		const { app, calls } = createApp(() => keys[i++]);
		const res1 = await post(app, { same: true });
		const res2 = await post(app, { same: true });
		expect([res1.status, res2.status]).toEqual([200, 200]);
		expect(calls()).toBe(2);
	});

	it("K11: keeps distinct lone-surrogate keys apart when bodies are identical", async () => {
		const keys = ["evt_\uD800", "evt_\uFFFD", "evt_\uDC00"];
		let i = 0;
		const { app, calls } = createApp(() => keys[i++]);

		for (const _ of keys) {
			await post(app, { same: true });
		}

		expect(calls()).toBe(3);
	});

	it("K9: passes the function's key to onCacheHit and the idempotencyKey variable", async () => {
		const hits: string[] = [];
		const store = memoryStore();
		const app = new Hono();
		app.use(
			"/hooks/*",
			idempotency({
				dangerouslyAllowGlobalKeys: true,
				store,
				key: () => "evt_9",
				onCacheHit: (key) => {
					hits.push(key);
				},
			}),
		);
		app.post("/hooks/event", (c) => c.json({ key: c.get("idempotencyKey") }));

		const res1 = await post(app, { id: "evt_9" });
		await post(app, { id: "evt_9" });

		expect(await res1.json()).toEqual({ key: "evt_9" });
		expect(hits).toEqual(["evt_9"]);
	});

	it("K12: uses a numeric key as its decimal string", async () => {
		const { app, store, calls } = createApp(
			async (c) => (await c.req.json<{ id: string }>()).id as unknown as string,
		);

		const res1 = await post(app, { id: 12345 });
		const res2 = await post(app, { id: 12345 });

		expect(res1.status).toBe(200);
		expect(res2.status).toBe(200);
		expect(res2.headers.get("Idempotency-Replayed")).toBe("true");
		expect(calls()).toBe(1);
		expect((await store.get("POST:/hooks/event:12345"))?.status).toBe("completed");
	});

	it("K13: treats a key that is neither a string nor a number as missing", async () => {
		const { app, calls } = createApp(
			async (c) => (await c.req.json<{ id: string }>()).id as unknown as string,
		);

		for (const id of [{ a: 1 }, ["evt"], true, null]) {
			const res = await post(app, { id });
			expect(res.status).toBe(200);
			expect(res.headers.get("Idempotency-Replayed")).toBeNull();
		}
		expect(calls()).toBe(4);
	});

	it("K14: returns MISSING_KEY for a non-string key when required", async () => {
		const { app, calls } = createApp(() => ({ id: "evt" }) as unknown as string, {
			required: true,
		});

		const res = await post(app, { id: "evt" });

		expect(res.status).toBe(400);
		expect(calls()).toBe(0);
	});
});
