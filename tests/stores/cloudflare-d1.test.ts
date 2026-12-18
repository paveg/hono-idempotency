import { createRequire } from "node:module";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type D1DatabaseLike, d1Store } from "../../src/stores/cloudflare-d1.js";
import { makeRecord, makeResponse } from "../helpers.js";

/**
 * Minimal D1Database mock that uses a Map to simulate SQL storage.
 * Supports TTL filtering via created_at threshold bound parameters.
 */
function createMockD1(): D1DatabaseMock {
	const rows = new Map<string, Record<string, unknown>>();

	function createStatement(sql: string) {
		let boundParams: unknown[] = [];

		const stmt = {
			bind(...params: unknown[]) {
				boundParams = params;
				return stmt;
			},
			async run() {
				if (sql.startsWith("CREATE TABLE")) {
					return { success: true, meta: { changes: 0 } };
				}
				if (sql.startsWith("INSERT INTO")) {
					// Params: key, fingerprint, status, response, created_at, ttlThreshold
					const key = boundParams[0] as string;
					const ttlThreshold = boundParams[5] as number | undefined;
					const existing = rows.get(key);
					if (existing) {
						// Check TTL: if expired (created_at < threshold), allow overwrite
						if (
							ttlThreshold !== undefined &&
							(existing.created_at as number) < ttlThreshold
						) {
							rows.delete(key);
						} else {
							return { success: true, meta: { changes: 0 } };
						}
					}
					rows.set(key, {
						key,
						fingerprint: boundParams[1],
						status: boundParams[2],
						response: boundParams[3],
						created_at: boundParams[4],
					});
					return { success: true, meta: { changes: 1 } };
				}
				if (sql.startsWith("UPDATE")) {
					const key = boundParams[2] as string;
					const row = rows.get(key);
					if (row) {
						row.status = boundParams[0];
						row.response = boundParams[1];
					}
					return { success: true, meta: { changes: row ? 1 : 0 } };
				}
				if (sql.startsWith("DELETE") && sql.includes("created_at")) {
					// Bulk purge: DELETE ... WHERE created_at < ?
					const threshold = boundParams[0] as number;
					let deleted = 0;
					for (const [key, row] of rows) {
						if ((row.created_at as number) < threshold) {
							rows.delete(key);
							deleted++;
						}
					}
					return { success: true, meta: { changes: deleted } };
				}
				if (sql.startsWith("DELETE")) {
					const key = boundParams[0] as string;
					rows.delete(key);
					return { success: true, meta: { changes: 1 } };
				}
				return { success: true, meta: { changes: 0 } };
			},
			async first() {
				if (sql.startsWith("SELECT")) {
					const key = boundParams[0] as string;
					const ttlThreshold = boundParams[1] as number | undefined;
					const row = rows.get(key);
					if (!row) return null;
					if (ttlThreshold !== undefined && (row.created_at as number) < ttlThreshold) {
						return null;
					}
					return row;
				}
				return null;
			},
		};
		return stmt;
	}

	return {
		rows,
		prepare: (sql: string) => createStatement(sql),
	};
}

interface D1DatabaseMock {
	rows: Map<string, Record<string, unknown>>;
	prepare(sql: string): {
		bind(...params: unknown[]): {
			run(): Promise<{ success: boolean; meta: { changes: number } }>;
			first(): Promise<Record<string, unknown> | null>;
		};
		run(): Promise<{ success: boolean; meta: { changes: number } }>;
		first(): Promise<Record<string, unknown> | null>;
	};
}

// Real SQLite behind the D1 interface: the Map mock cannot show how SQLite resolves
// a PRIMARY KEY conflict.
function sqliteD1(): D1DatabaseLike {
	const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
	const db = new DatabaseSync(":memory:");
	return {
		prepare(sql: string) {
			let params: unknown[] = [];
			const stmt = {
				bind(...p: unknown[]) {
					params = p;
					return stmt;
				},
				async run() {
					return {
						success: true,
						meta: { changes: Number(db.prepare(sql).run(...params).changes) },
					};
				},
				async first() {
					return db.prepare(sql).get(...params) ?? null;
				},
			};
			return stmt;
		},
	};
}

describe("d1Store on SQLite", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("D1: lock() refuses a key whose row has not expired", async () => {
		const store = d1Store({ database: sqliteD1(), ttl: 1 });
		expect(await store.lock("k", makeRecord("k", "fp-old"))).toBe(true);
		expect(await store.lock("k", makeRecord("k", "fp-new"))).toBe(false);
		expect((await store.get("k"))?.fingerprint).toBe("fp-old");
	});

	it("D2: lock() re-acquires a key whose row expired but was not purged", async () => {
		const store = d1Store({ database: sqliteD1(), ttl: 1 });
		await store.lock("k", makeRecord("k", "fp-old"));
		await store.complete("k", makeResponse());
		vi.advanceTimersByTime(1001);
		expect(await store.lock("k", makeRecord("k", "fp-new"))).toBe(true);
		const saved = await store.get("k");
		expect(saved?.fingerprint).toBe("fp-new");
		expect(saved?.status).toBe("processing");
		expect(saved?.response).toBeUndefined();
	});
});

describe("d1Store", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("lock() returns true and saves the record when key does not exist", async () => {
		const db = createMockD1();
		const store = d1Store({ database: db as never });
		const record = makeRecord("key-1");

		const result = await store.lock("key-1", record);
		expect(result).toBe(true);

		const saved = await store.get("key-1");
		expect(saved?.key).toBe("key-1");
		expect(saved?.fingerprint).toBe("fp-abc");
		expect(saved?.status).toBe("processing");
	});

	it("lock() returns false when key already exists", async () => {
		const db = createMockD1();
		const store = d1Store({ database: db as never });
		const original = makeRecord("key-1", "fp-original");
		const duplicate = makeRecord("key-1", "fp-duplicate");

		await store.lock("key-1", original);
		const result = await store.lock("key-1", duplicate);

		expect(result).toBe(false);
		const saved = await store.get("key-1");
		expect(saved?.fingerprint).toBe("fp-original");
	});

	it("complete() updates record to completed with response", async () => {
		const db = createMockD1();
		const store = d1Store({ database: db as never });
		const record = makeRecord("key-1");
		const response = makeResponse();

		await store.lock("key-1", record);
		await store.complete("key-1", response);

		const saved = await store.get("key-1");
		expect(saved?.status).toBe("completed");
		expect(saved?.response).toEqual(response);
	});

	it("get() returns undefined for non-existent key", async () => {
		const db = createMockD1();
		const store = d1Store({ database: db as never });

		expect(await store.get("nonexistent")).toBeUndefined();
	});

	it("delete() removes the record", async () => {
		const db = createMockD1();
		const store = d1Store({ database: db as never });
		const record = makeRecord("key-1");

		await store.lock("key-1", record);
		expect(await store.get("key-1")).toBeDefined();

		await store.delete("key-1");
		expect(await store.get("key-1")).toBeUndefined();
	});

	it("complete() does nothing for non-existent key", async () => {
		const db = createMockD1();
		const store = d1Store({ database: db as never });

		await store.complete("nonexistent", makeResponse());
		expect(await store.get("nonexistent")).toBeUndefined();
	});

	it("complete() is a no-op when JSON.stringify throws on response", async () => {
		const db = createMockD1();
		const store = d1Store({ database: db as never });
		await store.lock("key-1", makeRecord("key-1"));

		vi.spyOn(JSON, "stringify").mockImplementationOnce(() => {
			throw new TypeError("BigInt serialization");
		});

		await store.complete("key-1", makeResponse());
		vi.restoreAllMocks();

		const saved = await store.get("key-1");
		expect(saved?.status).toBe("processing");
	});

	it("uses custom table name", async () => {
		const db = createMockD1();
		const store = d1Store({ database: db as never, tableName: "custom_table" });
		const record = makeRecord("key-1");

		const result = await store.lock("key-1", record);
		expect(result).toBe(true);

		const saved = await store.get("key-1");
		expect(saved?.key).toBe("key-1");
	});

	// TTL: expired entries are not returned by get()
	it("get() returns undefined for expired entries", async () => {
		const db = createMockD1();
		const store = d1Store({ database: db as never, ttl: 1 }); // 1 second

		await store.lock("key-1", makeRecord("key-1"));
		expect(await store.get("key-1")).toBeDefined();

		vi.advanceTimersByTime(1001); // 1001ms > 1s TTL

		expect(await store.get("key-1")).toBeUndefined();
	});

	// TTL: lock() succeeds after TTL expiry
	it("lock() succeeds after TTL expiry (re-acquirable)", async () => {
		const db = createMockD1();
		const store = d1Store({ database: db as never, ttl: 1 }); // 1 second

		await store.lock("key-1", makeRecord("key-1", "fp-old"));

		vi.advanceTimersByTime(1001); // 1001ms > 1s TTL

		const result = await store.lock("key-1", makeRecord("key-1", "fp-new"));
		expect(result).toBe(true);

		const saved = await store.get("key-1");
		expect(saved?.fingerprint).toBe("fp-new");
	});

	// purge() — physically delete expired rows
	it("purge() removes expired rows and returns count", async () => {
		const db = createMockD1();
		const store = d1Store({ database: db as never, ttl: 1 });

		await store.lock("key-1", makeRecord("key-1"));
		await store.lock("key-2", makeRecord("key-2"));

		vi.advanceTimersByTime(1001);

		await store.lock("key-3", makeRecord("key-3")); // not expired

		const purged = await store.purge();
		expect(purged).toBe(2);
		expect(await store.get("key-3")).toBeDefined();
	});

	it("purge() returns 0 when nothing to clean", async () => {
		const db = createMockD1();
		const store = d1Store({ database: db as never, ttl: 10 });

		await store.lock("key-1", makeRecord("key-1"));
		const purged = await store.purge();
		expect(purged).toBe(0);
	});

	// tableName validation
	it("throws on invalid table name", () => {
		const db = createMockD1();
		expect(() =>
			d1Store({ database: db as never, tableName: "keys; DROP TABLE users--" }),
		).toThrow(/invalid table name/i);
	});

	it("get() returns record with response: undefined on corrupt JSON in response column", async () => {
		const db = createMockD1();
		const store = d1Store({ database: db as never });

		await store.lock("key-1", makeRecord("key-1"));
		// Simulate corrupt JSON stored in the response column
		const row = db.rows.get("key-1") as Record<string, unknown>;
		row.status = "completed";
		row.response = "not-valid-json{{{";

		const saved = await store.get("key-1");
		expect(saved).toBeDefined();
		expect(saved?.status).toBe("completed");
		expect(saved?.response).toBeUndefined();
	});

	it("get() still returns record at exact TTL boundary (created_at >= threshold)", async () => {
		const db = createMockD1();
		const store = d1Store({ database: db as never, ttl: 1 }); // 1 second

		await store.lock("key-1", makeRecord("key-1"));

		// Advance exactly 1000ms = 1s TTL → created_at equals threshold → still valid
		vi.advanceTimersByTime(1000);
		expect(await store.get("key-1")).toBeDefined();

		// 1ms later → created_at < threshold → expired
		vi.advanceTimersByTime(1);
		expect(await store.get("key-1")).toBeUndefined();
	});

	it("delete() on non-existent key is a no-op", async () => {
		const db = createMockD1();
		const store = d1Store({ database: db as never });

		// Should not throw
		await store.delete("nonexistent");
		expect(await store.get("nonexistent")).toBeUndefined();
	});

	it("purge() on empty store returns 0", async () => {
		const db = createMockD1();
		const store = d1Store({ database: db as never });

		const purged = await store.purge();
		expect(purged).toBe(0);
	});

	it("accepts valid table names", () => {
		const db = createMockD1();
		expect(() => d1Store({ database: db as never, tableName: "my_keys" })).not.toThrow();
		expect(() => d1Store({ database: db as never, tableName: "_private" })).not.toThrow();
		expect(() => d1Store({ database: db as never, tableName: "Keys123" })).not.toThrow();
	});

	it("creates the table once, with the configured name", async () => {
		const db = createMockD1();
		const sqls: string[] = [];
		const spied = {
			...db,
			prepare: (sql: string) => {
				sqls.push(sql);
				return db.prepare(sql);
			},
		};
		const store = d1Store({ database: spied as never, tableName: "idem_keys" });
		await store.get("a");
		await store.lock("a", makeRecord("a"));
		await store.get("a");
		const creates = sqls.filter((s) => s.startsWith("CREATE TABLE"));
		expect(creates).toHaveLength(1);
		expect(creates[0]).toMatch(
			/^CREATE TABLE IF NOT EXISTS idem_keys \(\s+key TEXT PRIMARY KEY,/,
		);
	});

	it("rejects table names that only end in a valid identifier", () => {
		expect(() => d1Store({ database: createMockD1() as never, tableName: "1abc" })).toThrow();
		expect(() => d1Store({ database: createMockD1() as never, tableName: "x;drop" })).toThrow();
	});

	it("returns no response for a record without one", async () => {
		const store = d1Store({ database: createMockD1() as never });
		await store.lock("a", makeRecord("a"));
		const record = await store.get("a");
		expect(record).toBeDefined();
		expect(record?.response).toBeUndefined();
	});
});

describe("d1Store waits for each statement", () => {
	// Statements finish on a later macrotask, so one the store does not await is still running
	// when the store's method returns.
	const slowD1 = () => {
		const db = createMockD1();
		const log: string[] = [];
		const slow =
			<T>(verb: string, fn: () => Promise<T>) =>
			async (): Promise<T> => {
				log.push(`start ${verb}`);
				await new Promise((r) => setTimeout(r, 1));
				const result = await fn();
				log.push(`end ${verb}`);
				return result;
			};
		const prepare = (sql: string) => {
			const verb = sql.split(" ")[0];
			const wrap = (stmt: ReturnType<D1DatabaseMock["prepare"]>) => ({
				run: slow(verb, () => stmt.run()),
				first: slow(verb, () => stmt.first()),
			});
			const stmt = db.prepare(sql);
			return { ...wrap(stmt), bind: (...params: unknown[]) => wrap(stmt.bind(...params)) };
		};
		return { database: { prepare } as never, log };
	};

	const calls: Record<string, (store: ReturnType<typeof d1Store>) => Promise<unknown>> = {
		get: (s) => s.get("a"),
		lock: (s) => s.lock("a", makeRecord("a")),
		complete: (s) => s.complete("a", makeResponse()),
		delete: (s) => s.delete("a"),
		purge: (s) => s.purge(),
	};
	const verbs: Record<string, string> = {
		get: "SELECT",
		lock: "INSERT",
		complete: "UPDATE",
		delete: "DELETE",
		purge: "DELETE",
	};

	for (const [method, call] of Object.entries(calls)) {
		it(`${method}() creates the table, then runs its statement, before returning`, async () => {
			const { database, log } = slowD1();
			await call(d1Store({ database }));
			const verb = verbs[method];
			expect(log).toEqual(["start CREATE", "end CREATE", `start ${verb}`, `end ${verb}`]);
		});
	}
});
