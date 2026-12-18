import {
	type IdempotencyRecord,
	RECORD_STATUS_COMPLETED,
	type RECORD_STATUS_PROCESSING,
	type StoredResponse,
} from "../types.js";
import type { IdempotencyStore } from "./types.js";

const DEFAULT_TABLE = "idempotency_keys";
const DEFAULT_TTL = 86400; // 24 hours in seconds
const TABLE_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/** Minimal D1Database subset used by d1Store (avoids @cloudflare/workers-types dependency). */
export interface D1DatabaseLike {
	prepare(sql: string): D1PreparedStatementLike;
}

export interface D1PreparedStatementLike {
	bind(...params: unknown[]): D1PreparedStatementLike;
	run(): Promise<{ success: boolean; meta: { changes: number } }>;
	first(): Promise<Record<string, unknown> | null>;
}

export interface D1StoreOptions {
	/** Cloudflare D1 database binding. */
	database: D1DatabaseLike;
	/** Table name (default: "idempotency_keys"). Must match /^[a-zA-Z_][a-zA-Z0-9_]*$/. */
	tableName?: string;
	/** TTL in seconds (default: 86400 = 24h). Expired rows are ignored by get/lock. */
	ttl?: number;
}

export function d1Store(options: D1StoreOptions): IdempotencyStore {
	const { database: db, tableName = DEFAULT_TABLE, ttl = DEFAULT_TTL } = options;

	if (!TABLE_NAME_RE.test(tableName)) {
		throw new Error(`Invalid table name: "${tableName}". Must match ${TABLE_NAME_RE}`);
	}

	let initialized = false;

	const ensureTable = async (): Promise<void> => {
		if (initialized) return;
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ${tableName} (
				key TEXT PRIMARY KEY,
				fingerprint TEXT NOT NULL,
				status TEXT NOT NULL,
				response TEXT,
				created_at INTEGER NOT NULL
			)`,
			)
			.run();
		initialized = true;
	};

	const ttlThreshold = (): number => {
		return Date.now() - ttl * 1000;
	};

	const toRecord = (row: Record<string, unknown>): IdempotencyRecord => {
		let response: StoredResponse | undefined;
		if (row.response) {
			try {
				response = JSON.parse(row.response as string) as StoredResponse;
			} catch {
				// Corrupt JSON in storage — degrade gracefully like other stores
			}
		}
		return {
			key: row.key as string,
			fingerprint: row.fingerprint as string,
			status: row.status as typeof RECORD_STATUS_PROCESSING | typeof RECORD_STATUS_COMPLETED,
			response,
			createdAt: row.created_at as number,
		};
	};

	return {
		async get(key) {
			await ensureTable();
			const row = await db
				.prepare(`SELECT * FROM ${tableName} WHERE key = ? AND created_at >= ?`)
				.bind(key, ttlThreshold())
				.first();
			if (!row) return undefined;
			return toRecord(row);
		},

		async lock(key, record) {
			await ensureTable();
			const result = await db
				.prepare(
					// An expired row that purge() has not removed yet is taken over in place.
					`INSERT INTO ${tableName} (key, fingerprint, status, response, created_at)
					VALUES (?, ?, ?, ?, ?)
					ON CONFLICT(key) DO UPDATE SET fingerprint = excluded.fingerprint,
						status = excluded.status, response = excluded.response,
						created_at = excluded.created_at
					WHERE ${tableName}.created_at < ?`,
				)
				.bind(
					key,
					record.fingerprint,
					record.status,
					null,
					record.createdAt,
					ttlThreshold(),
				)
				.run();
			return result.meta.changes > 0;
		},

		async complete(key, response) {
			await ensureTable();
			let serialized: string;
			try {
				serialized = JSON.stringify(response);
			} catch {
				return;
			}
			await db
				.prepare(`UPDATE ${tableName} SET status = ?, response = ? WHERE key = ?`)
				.bind(RECORD_STATUS_COMPLETED, serialized, key)
				.run();
		},

		async delete(key) {
			await ensureTable();
			await db.prepare(`DELETE FROM ${tableName} WHERE key = ?`).bind(key).run();
		},

		async purge() {
			await ensureTable();
			const result = await db
				.prepare(`DELETE FROM ${tableName} WHERE created_at < ?`)
				.bind(ttlThreshold())
				.run();
			return result.meta.changes;
		},
	};
}
