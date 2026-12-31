/**
 * The signed request the browser sends to get a temporary Pinata upload key
 * (netlify/functions/pinata-key.mts). Shared by the client and the function.
 */
export const UPLOAD_AUTH_TYPE = 'qrougee_upload_auth';
/** How old (or how far in the future) a signed request may be. */
export const UPLOAD_AUTH_MAX_AGE_MS = 5 * 60 * 1000;

export interface SignedUploadAuth {
    payload: Record<string, unknown>;
    signature: string;
    public_key: string;
}

export type Verify = (tx: { payload: never; signature: string; public_key: string }) => boolean;

export const checkUploadAuth = (body: unknown, now: number, verify: Verify) =>
    checkSigned(body, now, verify, UPLOAD_AUTH_TYPE);

/** Checks a fresh wallet signature over a request of the given type. */
export function checkSigned(
    body: unknown,
    now: number,
    verify: Verify,
    type: string,
): { ok: true; from: string } | { ok: false; error: string } {
    const b = body as Partial<SignedUploadAuth> | null;
    if (!b || typeof b !== 'object' || !b.payload || typeof b.signature !== 'string' || typeof b.public_key !== 'string') {
        return { ok: false, error: 'Missing signed request' };
    }
    const p = b.payload;
    if (p.type !== type) return { ok: false, error: 'Wrong request type' };
    if (p.from !== b.public_key) return { ok: false, error: 'payload.from must be the signing key' };
    if (typeof p.nonce !== 'string' || p.nonce.length < 8) return { ok: false, error: 'nonce required' };
    const ts = Number(p.timestamp);
    if (!Number.isFinite(ts) || Math.abs(now - ts) > UPLOAD_AUTH_MAX_AGE_MS) {
        return { ok: false, error: 'Request expired. Check your clock and try again.' };
    }
    if (!verify({ payload: p as never, signature: b.signature, public_key: b.public_key })) {
        return { ok: false, error: 'Bad signature' };
    }
    return { ok: true, from: b.public_key };
}
