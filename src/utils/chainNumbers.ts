/**
 * Exact number handling for RougeChain amounts (ported from LATTICE).
 *
 * XRGE has 9 decimals, so a JS number only holds quanta exactly up to 2^53
 * (~9,007,199 XRGE). Above that we keep amounts as bigint, sign and post them
 * with the SDK's stringifyJson, and read node responses without rounding.
 */

/** Contracts store u64 but refuse anything above i64::MAX. */
export const MAX_QUANTA = 9_223_372_036_854_775_807n;

/**
 * A quanta amount ready for a contract argument: a plain number while it fits
 * exactly, a bigint above 2^53 (SDK >= 1.16 signs and posts it as exact digits).
 */
export function safeQuanta(q: bigint, what = 'amount'): number | bigint {
    if (q <= 0n) throw new Error(`The ${what} must be greater than 0`);
    if (q > MAX_QUANTA) {
        throw new Error(`The ${what} is too large (max ${(MAX_QUANTA / 1_000_000_000n).toLocaleString('en-US')} XRGE)`);
    }
    return q <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(q) : q;
}

/** Parse an integer that may arrive as number, numeric string or bigint. */
export function toQuanta(v: unknown, what = 'amount'): bigint {
    if (typeof v === 'bigint') return v;
    if (typeof v === 'number' && Number.isSafeInteger(v)) return BigInt(v);
    if (typeof v === 'string' && /^\d+$/.test(v.trim())) return BigInt(v.trim());
    throw new Error(`The ${what} is not a whole number of quanta`);
}

/**
 * Wallet extensions (and in-app browsers) pass the payload through
 * JSON.stringify, which throws on bigint. Any integer a double holds exactly
 * prints the same digits as a number (below 1e21), so convert those back: the
 * signed bytes are identical.
 */
export function wireNumbers<T>(v: T): T {
    if (typeof v === 'bigint') {
        const n = Number(v);
        return (Math.abs(n) < 1e21 && BigInt(n) === v ? n : v) as T;
    }
    if (Array.isArray(v)) return v.map(wireNumbers) as T;
    if (v && typeof v === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(v)) out[k] = wireNumbers(x);
        return out as T;
    }
    return v;
}

export function hasBigInt(v: unknown): boolean {
    if (typeof v === 'bigint') return true;
    if (v && typeof v === 'object') return Object.values(v).some(hasBigInt);
    return false;
}

/**
 * Quote JSON integers too big for a JS number (16+ digits, outside strings) so
 * JSON.parse keeps them exact as strings. Fractions and exponents are skipped
 * whole, so a long fee like 1.17000000000000001776 is never mistaken for a big
 * integer.
 */
export function quoteBigInts(text: string): string {
    let out = '';
    let i = 0;
    let start = 0;
    const n = text.length;
    while (i < n) {
        const c = text[i];
        if (c === '"') {
            i++;
            while (i < n && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
            i++;
            continue;
        }
        if ((c >= '0' && c <= '9') || c === '-') {
            let j = i + (c === '-' ? 1 : 0);
            while (j < n && text[j] >= '0' && text[j] <= '9') j++;
            const isInt = j - i >= 16 && text[j] !== '.' && text[j] !== 'e' && text[j] !== 'E';
            if (isInt) {
                out += text.slice(start, i) + '"' + text.slice(i, j) + '"';
                start = j;
            } else {
                while (j < n && /[0-9.eE+-]/.test(text[j])) j++;
            }
            i = j;
            continue;
        }
        i++;
    }
    return out + text.slice(start);
}

/** Parse a JSON response body without rounding big integers. */
export function parseJsonExact<T = unknown>(text: string): T {
    return JSON.parse(quoteBigInts(text)) as T;
}

/** A fetch whose JSON responses keep big integers exact (as strings). */
export const losslessFetch: typeof fetch = async (input, init) => {
    const res = await fetch(input, init);
    const type = res.headers.get('content-type') ?? '';
    if (!type.includes('json')) return res;
    const text = await res.text();
    return new Response(quoteBigInts(text), { status: res.status, statusText: res.statusText, headers: res.headers });
};

/**
 * Parse a whole-number amount typed by the user. The node stores transfer,
 * swap and pool amounts as integers, so a decimal would be cut off silently.
 */
export function parseWholeAmount(raw: string, unit: string): number {
    const s = raw.trim();
    if (!/^\d+(\.0*)?$/.test(s)) {
        if (/^\d*\.\d+$/.test(s)) throw new Error(`Use a whole number of ${unit}. Decimals aren't supported here.`);
        throw new Error('Enter an amount greater than 0');
    }
    const n = Number.parseInt(s, 10);
    if (!Number.isSafeInteger(n) || n <= 0) throw new Error('Enter an amount greater than 0');
    return n;
}
