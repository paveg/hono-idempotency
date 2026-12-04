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
