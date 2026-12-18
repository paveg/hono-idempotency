import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { generateFingerprint, timingSafeEqual } from "../src/fingerprint.js";

const bytes = (s: string) => new TextEncoder().encode(s);

describe("generateFingerprint", () => {
	it("hashes the body bytes as received, not decoded text", async () => {
		const a = await generateFingerprint("POST", "/u", new Uint8Array([0xff, 0x01]));
		const b = await generateFingerprint("POST", "/u", new Uint8Array([0xfe, 0x01]));
		expect(a).not.toBe(b);
	});

	it("produces the same hash for identical inputs", async () => {
		const a = await generateFingerprint("POST", "/api/orders", bytes('{"item":"A"}'));
		const b = await generateFingerprint("POST", "/api/orders", bytes('{"item":"A"}'));
		expect(a).toBe(b);
	});

	it("produces different hashes for different bodies", async () => {
		const a = await generateFingerprint("POST", "/api/orders", bytes('{"item":"A"}'));
		const b = await generateFingerprint("POST", "/api/orders", bytes('{"item":"B"}'));
		expect(a).not.toBe(b);
	});

	it("produces different hashes for different methods", async () => {
		const a = await generateFingerprint("POST", "/api/orders", bytes('{"item":"A"}'));
		const b = await generateFingerprint("PATCH", "/api/orders", bytes('{"item":"A"}'));
		expect(a).not.toBe(b);
	});

	it("produces different hashes for different paths", async () => {
		const a = await generateFingerprint("POST", "/api/orders", bytes('{"item":"A"}'));
		const b = await generateFingerprint("POST", "/api/items", bytes('{"item":"A"}'));
		expect(a).not.toBe(b);
	});

	it("is the SHA-256 hex digest of method:path:body", async () => {
		// Several bytes of this digest are below 0x10, so each byte must keep its leading zero.
		const data = 'POST:/api/orders:{"item":"A"}';
		const expected = createHash("sha256").update(data).digest("hex");
		expect(await generateFingerprint("POST", "/api/orders", bytes('{"item":"A"}'))).toBe(
			expected,
		);
	});

	it("handles empty body", async () => {
		const a = await generateFingerprint("POST", "/api/orders", bytes(""));
		const b = await generateFingerprint("POST", "/api/orders", bytes(""));
		expect(a).toBe(b);
		expect(a).toMatch(/^[a-f0-9]{64}$/);
	});

	// Known limitation: colon delimiter can collide when inputs contain colons.
	// Not a practical issue since HTTP methods never contain colons and
	// colons in paths are extremely rare.
	it("colon in path/body can produce collisions (known limitation)", async () => {
		const a = await generateFingerprint("POST", "/api:v2", bytes("body"));
		const b = await generateFingerprint("POST", "/api", bytes("v2:body"));
		// Both concatenate to "POST:/api:v2:body" — same hash
		expect(a).toBe(b);
	});

	it("all empty inputs produce consistent hash", async () => {
		const a = await generateFingerprint("", "", bytes(""));
		const b = await generateFingerprint("", "", bytes(""));
		expect(a).toBe(b);
		expect(a).toMatch(/^[a-f0-9]{64}$/);
	});

	it("empty vs non-empty inputs are distinct", async () => {
		const empty = await generateFingerprint("", "", bytes(""));
		const nonEmpty = await generateFingerprint("POST", "/", bytes(""));
		expect(empty).not.toBe(nonEmpty);
	});

	it("returns a hex-encoded SHA-256 hash (64 chars)", async () => {
		const hash = await generateFingerprint("POST", "/api/orders", bytes("body"));
		expect(hash).toMatch(/^[a-f0-9]{64}$/);
	});
});

describe("timingSafeEqual", () => {
	it("returns true for identical strings", () => {
		expect(timingSafeEqual("abc", "abc")).toBe(true);
	});

	it("returns false for different strings of same length", () => {
		expect(timingSafeEqual("abc", "abd")).toBe(false);
	});

	it("returns false for different lengths", () => {
		expect(timingSafeEqual("abc", "abcd")).toBe(false);
	});

	it("returns true for empty strings", () => {
		expect(timingSafeEqual("", "")).toBe(true);
	});

	it("returns false for empty vs non-empty", () => {
		expect(timingSafeEqual("", "a")).toBe(false);
	});

	it("handles SHA-256 hex strings (64 chars)", () => {
		const hash = "a".repeat(64);
		expect(timingSafeEqual(hash, hash)).toBe(true);
		expect(timingSafeEqual(hash, `b${hash.slice(1)}`)).toBe(false);
		expect(timingSafeEqual(hash, `${hash.slice(0, 63)}b`)).toBe(false);
	});
});
