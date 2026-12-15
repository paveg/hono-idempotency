import { type IdempotencyRecord, RECORD_STATUS_COMPLETED } from "../types.js";
import type { IdempotencyStore } from "./types.js";

const DEFAULT_TTL = 86400; // 24 hours in seconds

/** node-redis: `set(key, value, { NX, EX })`. Also the shape of hand-written clients. */
export interface RedisClientLike {
	get(key: string): Promise<string | null>;
	set(
		key: string,
		value: string,
		options?: { NX?: boolean; EX?: number },
	): Promise<string | null>;
	del(...keys: string[]): Promise<number>;
}

/**
 * ioredis (Redis or Cluster). The store sends `SET key value EX ttl [NX]` through `call()`, so a
 * wrapper that forwards ioredis but overrides `set()` still gets an atomic lock.
 */
export interface IORedisClientLike {
	get(key: string): Promise<string | null>;
	del(...keys: string[]): Promise<number>;
	/** ioredis's generic command method; its presence tells ioredis apart from the others. */
	call(command: string, ...args: (string | number)[]): Promise<unknown>;
}

/**
 * @upstash/redis: lowercase `set(key, value, { nx, ex })`. With its default automatic
 * deserialization, `get()` returns the parsed record instead of a JSON string.
 */
export interface UpstashRedisClientLike {
	get(key: string): Promise<unknown>;
	set(
		key: string,
		value: string,
		options: { nx: true; ex: number } | { ex: number },
	): Promise<unknown>;
	del(...keys: string[]): Promise<number>;
}

/** A client from ioredis, node-redis or @upstash/redis, passed as is. */
export type RedisStoreClient = RedisClientLike | IORedisClientLike | UpstashRedisClientLike;

type SetWithTtl = (key: string, value: string, ttl: number, nx: boolean) => Promise<boolean>;

/** Builds the one SET call the store needs (`SET key value EX ttl [NX]`) for the given client. */
function setWithTtl(client: RedisStoreClient): SetWithTtl {
	if ("call" in client) {
		const io = client as IORedisClientLike;
		return async (key, value, ttl, nx) =>
			(await (nx
				? io.call("SET", key, value, "EX", ttl, "NX")
				: io.call("SET", key, value, "EX", ttl))) === "OK";
	}
	// node-redis reads NX/EX and @upstash/redis reads nx/ex; each ignores the other's keys.
	const set = client.set as (key: string, value: string, options: object) => Promise<unknown>;
	return async (key, value, ttl, nx) =>
		(await set.call(
			client,
			key,
			value,
			nx ? { NX: true, EX: ttl, nx: true, ex: ttl } : { EX: ttl, ex: ttl },
		)) === "OK";
}

const decoder = new TextDecoder();

/**
 * Parses a stored record: a JSON string, a Buffer (node-redis with a Buffer type mapping), or an
 * object when the client already parsed it (@upstash/redis).
 */
function parseRecord(raw: unknown): IdempotencyRecord | undefined {
	if (raw === null) return undefined;
	if (raw instanceof Uint8Array) raw = decoder.decode(raw);
	else if (typeof raw === "object") return raw as IdempotencyRecord;
	let record: IdempotencyRecord | undefined;
	try {
		record = JSON.parse(String(raw)) as IdempotencyRecord;
	} catch {
		// Corrupt JSON (or a client that returns undefined): treat as absent.
	}
	return record;
}

export interface RedisStoreOptions {
	/** A node-redis client, or a hand-written one. See the `redisStore` overloads for the others. */
	client: RedisClientLike;
	/** TTL in seconds (default: 86400 = 24h). Passed as Redis EX option. */
	ttl?: number;
}

/** Options that take any supported client: ioredis, node-redis or @upstash/redis. */
export type RedisStoreClientOptions = Omit<RedisStoreOptions, "client"> & {
	client: RedisStoreClient;
};

// Two overloads: RedisStoreOptions first, so a client written inline keeps its parameter types.
export function redisStore(options: RedisStoreOptions): IdempotencyStore;
export function redisStore(options: RedisStoreClientOptions): IdempotencyStore;
export function redisStore(options: RedisStoreClientOptions): IdempotencyStore {
	const { client, ttl = DEFAULT_TTL } = options;
	const set = setWithTtl(client);

	return {
		async get(key) {
			return parseRecord(await client.get(key));
		},

		async lock(key, record) {
			let serialized: string;
			try {
				serialized = JSON.stringify(record);
			} catch {
				return false;
			}
			return set(key, serialized, ttl, true);
		},

		async complete(key, response) {
			const record = parseRecord(await client.get(key));
			if (!record) return;
			record.status = RECORD_STATUS_COMPLETED;
			record.response = response;
			const elapsed = Math.floor((Date.now() - record.createdAt) / 1000);
			const remaining = Math.max(1, ttl - elapsed);
			let serialized: string;
			try {
				serialized = JSON.stringify(record);
			} catch {
				return;
			}
			await set(key, serialized, remaining, false);
		},

		async delete(key) {
			await client.del(key);
		},

		async purge() {
			// Redis handles expiration automatically via EX — no manual purge needed
			return 0;
		},
	};
}
