const encoder = new TextEncoder();
const HEX_TABLE = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

/** SHA-256 of `${method}:${target}:` followed by the body bytes as received. */
export async function generateFingerprint(
	method: string,
	target: string,
	body: ArrayBuffer | Uint8Array,
): Promise<string> {
	const head = encoder.encode(`${method}:${target}:`);
	const data = new Uint8Array(head.byteLength + body.byteLength);
	data.set(head);
	data.set(new Uint8Array(body), head.byteLength);
	const hashBuffer = await crypto.subtle.digest("SHA-256", data);
	const bytes = new Uint8Array(hashBuffer);
	let hex = "";
	for (let i = 0; i < bytes.length; i++) {
		hex += HEX_TABLE[bytes[i]];
	}
	return hex;
}

/** Constant-time string comparison to prevent timing side-channel attacks on fingerprint matching. */
export function timingSafeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	const aBytes = encoder.encode(a);
	const bBytes = encoder.encode(b);
	let diff = 0;
	for (const [i, byte] of aBytes.entries()) {
		diff |= byte ^ bBytes[i];
	}
	return diff === 0;
}
