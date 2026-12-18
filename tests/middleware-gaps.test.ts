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

const post = (app: Hono, body: BodyInit, headers: Record<string, string> = {}) =>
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

describe("request and response bytes", () => {
	const app = (handler: Parameters<Hono["post"]>[1]) => {
		const a = new Hono();
		a.use("/api", idempotency({ store: memoryStore(), dangerouslyAllowGlobalKeys: true }));
		a.post("/api", handler);
		return a;
	};

	it("MG6: a reused key with a different query string is a fingerprint mismatch", async () => {
		const a = app((c) => c.json({ amount: c.req.query("amount") }));
		const init = { method: "POST", headers: { "Idempotency-Key": "k" } };
		expect((await a.request("/api?amount=5", init)).status).toBe(200);
		const res = await a.request("/api?amount=5000", init);
		expect(res.status).toBe(422);
	});

	it("MG7: binary request bodies keep their bytes and fingerprint distinctly", async () => {
		const a = app(async (c) => c.json({ first: new Uint8Array(await c.req.arrayBuffer())[0] }));
		const first = await post(a, new Uint8Array([0xff, 0x01]));
		expect(await first.json()).toEqual({ first: 0xff });
		const second = await post(a, new Uint8Array([0xfe, 0x01]));
		expect(second.status).toBe(422);
	});

	it("MG8: binary responses are returned and replayed byte for byte", async () => {
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00]);
		const a = app(() => new Response(png, { headers: { "content-type": "image/png" } }));
		const first = new Uint8Array(await (await post(a, "")).arrayBuffer());
		const replay = await post(a, "");
		expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
		expect(first).toEqual(png);
		expect(new Uint8Array(await replay.arrayBuffer())).toEqual(png);
	});

	it("MG9: text responses keep a leading BOM", async () => {
		// Response.text() strips a BOM, so compare bytes.
		const csv = new TextEncoder().encode("\uFEFFid,name");
		const a = app(() => new Response(csv));
		expect(new Uint8Array(await (await post(a, "")).arrayBuffer())).toEqual(csv);
		expect(new Uint8Array(await (await post(a, "")).arrayBuffer())).toEqual(csv);
	});

	it("MG10: a 2xx response whose body fails releases the key", async () => {
		let runs = 0;
		const a = app(() => {
			runs++;
			const body = new ReadableStream({
				start(ctrl) {
					ctrl.error(new Error("upstream reset"));
				},
			});
			return new Response(body);
		});
		expect((await post(a, "")).status).toBe(500);
		expect((await post(a, "")).status).toBe(500);
		expect(runs).toBe(2);
	});

	it("MG11: methods are matched case-insensitively", async () => {
		const a = new Hono();
		a.use(
			"/api",
			idempotency({
				store: memoryStore(),
				dangerouslyAllowGlobalKeys: true,
				methods: ["post"],
				required: true,
			}),
		);
		a.post("/api", (c) => c.text("ok"));
		expect((await a.request("/api", { method: "POST" })).status).toBe(400);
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
