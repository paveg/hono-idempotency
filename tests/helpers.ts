import type { IdempotencyRecord, StoredResponse } from "../src/types.js";

export const makeRecord = (key: string, fingerprint = "fp-abc"): IdempotencyRecord => ({
	key,
	fingerprint,
	status: "processing",
	createdAt: Date.now(),
});

export const makeResponse = (): StoredResponse => ({
	status: 200,
	headers: { "content-type": "application/json" },
	body: '{"ok":true}',
});

/**
 * Wraps a storage client so every method resolves one macrotask after it ran and then logs its
 * name. A call the store does not await is still unlogged when the store's method returns.
 */
export const slowClient = <T extends object>(target: T, log: string[]): T =>
	new Proxy(target, {
		get(t, prop, receiver) {
			const value = Reflect.get(t, prop, receiver);
			if (typeof value !== "function") return value;
			return async (...args: unknown[]) => {
				const result = await value.apply(t, args);
				await new Promise((r) => setTimeout(r, 1));
				log.push(String(prop));
				return result;
			};
		},
	});
