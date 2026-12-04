// Globals that README and docs/guide.md examples use without declaring them.
// scripts/check-readme.mjs type-checks every example against src/ with these in scope.
declare const app: import("hono").Hono;
declare const process: { env: Record<string, string> };

// Cloudflare Workers types (@cloudflare/workers-types is not a dependency here)
type KVNamespace = import("hono-idempotency").KVNamespaceLike;
type D1Database = import("hono-idempotency").D1DatabaseLike;
type ScheduledController = { cron: string };
type ExecutionContext = { waitUntil(promise: Promise<unknown>): void };
declare module "cloudflare:workers" {
	export const env: {
		IDEMPOTENCY_DB: D1Database;
		IDEMPOTENCY_KV: KVNamespace;
		STRIPE_WEBHOOK_SECRET: string;
	};
	export abstract class DurableObject {
		ctx: { storage: import("hono-idempotency").DurableObjectStorageLike };
	}
}

// Redis clients are not dependencies here. The adapters in docs/guide.md were checked
// against redis 6, ioredis 5 and @upstash/redis 1 types; these stubs keep their shape.
declare module "redis" {
	export function createClient(options?: { url?: string }): {
		connect(): Promise<import("hono-idempotency").RedisClientLike>;
	};
}
declare module "ioredis" {
	export default class Redis {
		constructor(url?: string);
		get(key: string): Promise<string | null>;
		set(key: string, value: string, ...args: (string | number)[]): Promise<"OK" | null>;
		del(...keys: string[]): Promise<number>;
	}
}
declare module "@upstash/redis" {
	export class Redis {
		constructor(options: { url: string; token: string; automaticDeserialization?: boolean });
		get<T>(key: string): Promise<T | null>;
		set(key: string, value: string, options: { nx?: true; ex: number }): Promise<"OK" | null>;
		del(...keys: string[]): Promise<number>;
	}
}

// hono-webhook-verify is not a dependency here; this mirrors its public types.
declare module "hono-webhook-verify" {
	export type WebhookVerifyVariables = {
		webhookRawBody: string;
		webhookPayload: unknown;
		webhookProvider: string;
		webhookId?: string;
	};
	export function webhookVerify(options: {
		provider: unknown;
	}): import("hono").MiddlewareHandler<{ Variables: WebhookVerifyVariables }>;
}
declare module "hono-webhook-verify/providers/stripe" {
	export function stripe(options: { secret: string; tolerance?: number }): unknown;
}
