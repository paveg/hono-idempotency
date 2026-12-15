import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { idempotency } from "../src/middleware.js";
import { memoryStore } from "../src/stores/memory.js";
import type { IdempotencyStore, StoredResponse } from "../src/types.js";

const spyStore = () => {
	const inner = memoryStore();
	const completed: StoredResponse[] = [];
	let gets = 0;
	const store: IdempotencyStore = {
		...inner,
		get: (key) => {
			gets++;
			return inner.get(key);
		},
		complete: (key, response) => {
			completed.push(response);
			return inner.complete(key, response);
		},
	};
	return { store, completed, gets: () => gets };
};

const post = (app: Hono, body: string, headers: Record<string, string> = {}) =>
	app.request("/api", { method: "POST", headers: { "Idempotency-Key": "k", ...headers }, body });

describe("stored responses", () => {
	it("MG1: never stores set-cookie, content-length or transfer-encoding", async () => {
		const { store, completed } = spyStore();
		const app = new Hono();
		app.use("/api", idempotency({ store, dangerouslyAllowGlobalKeys: true }));
		app.post(
			"/api",
			() =>
				new Response("ok", {
					headers: {
						"set-cookie": "s=1",
						"content-length": "2",
						"transfer-encoding": "chunked",
						"x-keep": "1",
					},
				}),
		);
		await post(app, "{}");
		expect(completed[0].headers).toMatchObject({ "x-keep": "1" });
		for (const h of ["set-cookie", "content-length", "transfer-encoding"]) {
			expect(completed[0].headers, h).not.toHaveProperty(h);
		}
	});
});

describe("maxBodySize", () => {
	const app = (maxBodySize: number) => {
		const spy = spyStore();
		const a = new Hono();
		a.use(
			"/api",
			idempotency({ store: spy.store, dangerouslyAllowGlobalKeys: true, maxBodySize }),
		);
		a.post("/api", (c) => c.text("ok"));
		return { app: a, ...spy };
	};

	it("MG2: rejects on Content-Length alone, before touching the store", async () => {
		const { app: a, gets } = app(100);
		const res = await post(a, "x", { "Content-Length": "200" });
		expect(res.status).toBe(413);
		expect(gets()).toBe(0);
	});

	it("MG3: rejects a negative Content-Length", async () => {
		const { app: a, gets } = app(100);
		const res = await post(a, "x", { "Content-Length": "-1" });
		expect(res.status).toBe(413);
		expect(gets()).toBe(0);
	});

	it("MG4: accepts a body of exactly maxBodySize bytes", async () => {
		const { app: a } = app(4);
		expect((await post(a, "abcd")).status).toBe(200);
		expect((await post(a, "abcd")).headers.get("Idempotency-Replayed")).toBe("true");
	});
});

describe("hono-problem-details path", () => {
	beforeEach(() => {
		vi.resetModules();
	});

	it("MG5: builds error responses through hono-problem-details when installed", async () => {
		const seen: unknown[] = [];
		vi.doMock("hono-problem-details", () => ({
			problemDetails: (input: unknown) => {
				seen.push(input);
				return { getResponse: () => new Response("from-pd", { status: 499 }) };
			},
		}));
		const { idempotency: fresh } = await import("../src/middleware.js");
		const a = new Hono();
		a.use(
			"/api",
			fresh({ store: memoryStore(), dangerouslyAllowGlobalKeys: true, required: true }),
		);
		a.post("/api", (c) => c.text("ok"));
		const res = await a.request("/api", { method: "POST", body: "{}" });
		expect(await res.text()).toBe("from-pd");
		expect(seen).toHaveLength(1);
		expect(seen[0]).toMatchObject({ status: 400, title: "Idempotency-Key header is required" });
	});
});
