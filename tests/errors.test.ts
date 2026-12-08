import { describe, expect, it, vi } from "vitest";
import { IdempotencyErrors, problemResponse } from "../src/errors.js";

describe("problemResponse", () => {
	it("returns valid JSON response for normal ProblemDetail", () => {
		const problem = IdempotencyErrors.conflict();
		const res = problemResponse(problem);
		expect(res.status).toBe(409);
		expect(res.headers.get("Content-Type")).toBe("application/problem+json; charset=utf-8");
	});

	it("returns fallback 500 response when JSON.stringify throws", () => {
		const problem = IdempotencyErrors.conflict();
		vi.spyOn(JSON, "stringify").mockImplementationOnce(() => {
			throw new TypeError("Converting circular structure to JSON");
		});

		const res = problemResponse(problem);
		expect(res.status).toBe(500);
		vi.restoreAllMocks();
	});

	it("returns 500 for status below 200", () => {
		const problem = { ...IdempotencyErrors.conflict(), status: 99 };
		const res = problemResponse(problem);
		expect(res.status).toBe(500);
	});

	it("returns 500 for status above 599", () => {
		const problem = { ...IdempotencyErrors.conflict(), status: 999 };
		const res = problemResponse(problem);
		expect(res.status).toBe(500);
	});

	it("returns 500 for NaN status", () => {
		const problem = { ...IdempotencyErrors.conflict(), status: Number.NaN };
		const res = problemResponse(problem);
		expect(res.status).toBe(500);
	});

	it("returns 500 for non-integer status (e.g. 200.5)", () => {
		const problem = { ...IdempotencyErrors.conflict(), status: 200.5 };
		const res = problemResponse(problem);
		expect(res.status).toBe(500);
	});

	it("preserves extraHeaders in fallback response", () => {
		vi.spyOn(JSON, "stringify").mockImplementationOnce(() => {
			throw new TypeError("stringify fail");
		});

		const res = problemResponse(IdempotencyErrors.conflict(), { "Retry-After": "1" });
		expect(res.status).toBe(500);
		expect(res.headers.get("Retry-After")).toBe("1");
		vi.restoreAllMocks();
	});
});

describe("mutation-testing gaps", () => {
	it("keeps status 599 and 200, the ends of the allowed range", () => {
		expect(problemResponse({ ...IdempotencyErrors.conflict(), status: 599 }).status).toBe(599);
		expect(problemResponse({ ...IdempotencyErrors.conflict(), status: 200 }).status).toBe(200);
	});

	it("falls back to a minimal problem body when serialization fails", async () => {
		const problem = { ...IdempotencyErrors.conflict(), extra: 1n } as never;
		const res = problemResponse(problem);
		expect(await res.text()).toBe('{"title":"Internal Server Error","status":500}');
	});

	it("uses the documented error type URIs", () => {
		expect(IdempotencyErrors.missingKey().type).toBe(
			"https://hono-idempotency.dev/errors/missing-key",
		);
	});
});

describe("IdempotencyErrors", () => {
	const base = "https://hono-idempotency.dev/errors";

	it("builds each documented problem body", () => {
		expect(IdempotencyErrors.missingKey()).toEqual({
			type: `${base}/missing-key`,
			title: "Idempotency-Key header is required",
			status: 400,
			detail: "This endpoint requires an Idempotency-Key header",
			code: "MISSING_KEY",
		});
		expect(IdempotencyErrors.keyTooLong(256)).toEqual({
			type: `${base}/key-too-long`,
			title: "Idempotency-Key is too long",
			status: 400,
			detail: "Idempotency-Key must be at most 256 characters",
			code: "KEY_TOO_LONG",
		});
		expect(IdempotencyErrors.bodyTooLarge(1024)).toEqual({
			type: `${base}/body-too-large`,
			title: "Request body is too large",
			status: 413,
			detail: "Request body must be at most 1024 bytes",
			code: "BODY_TOO_LARGE",
		});
		expect(IdempotencyErrors.fingerprintMismatch()).toEqual({
			type: `${base}/fingerprint-mismatch`,
			title: "Idempotency-Key is already used with a different request",
			status: 422,
			detail:
				"A request with the same idempotency key but different parameters was already processed",
			code: "FINGERPRINT_MISMATCH",
		});
		expect(IdempotencyErrors.conflict()).toEqual({
			type: `${base}/conflict`,
			title: "A request is outstanding for this idempotency key",
			status: 409,
			detail: "A request with the same idempotency key is currently being processed",
			code: "CONFLICT",
		});
	});
});
