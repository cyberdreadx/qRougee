/**
 * Artist applications for free XRGE. Shared by the pages (/apply,
 * /applications) and the function that stores them (artist-grants.mts).
 */
import { checkSigned, type SignedUploadAuth, type Verify } from './uploadAuth';

/** The only wallet that can read and answer applications. */
export const GRANTS_OWNER = 'rouge1aw424sfk3w9h2grllyhwpgjsngcu8cegyuksdfdgtye05lmwrpjqg8dk4n';
/** Covers one release with the default settings, with a little to spare. */
export const GRANT_XRGE = 700;

export const APPLY_TYPE = 'qrougee_artist_apply';
export const LIST_TYPE = 'qrougee_grants_list';
export const RESOLVE_TYPE = 'qrougee_grants_resolve';

export interface ApplicationFields {
    name: string;
    link: string;
    contact: string;
    about: string;
}

export type GrantStatus = 'pending' | 'approved' | 'declined';

export interface Application extends ApplicationFields {
    address: string;
    at: number;
    status: GrantStatus;
}

export const LIMITS = { name: 80, link: 300, contact: 120, about: 600 } as const;

/** A web address people can open, or null. "soundcloud.com/me" is fine. */
export function cleanLink(input: string): string | null {
    const s = input.trim();
    if (!s || /\s/.test(s)) return null;
    try {
        const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
        if (!url.hostname.includes('.') || url.username || url.password) return null;
        return url.href.length <= LIMITS.link ? url.href : null;
    } catch {
        return null;
    }
}

export function checkApplication(
    input: Partial<Record<keyof ApplicationFields, unknown>>,
): { ok: true; fields: ApplicationFields } | { ok: false; error: string } {
    const text = (k: keyof ApplicationFields) => (typeof input[k] === 'string' ? (input[k] as string).trim() : '');
    const name = text('name');
    const contact = text('contact');
    const about = text('about');
    const link = cleanLink(text('link'));
    if (!name) return { ok: false, error: 'Add your artist name.' };
    if (!link) return { ok: false, error: 'Add a link to your music, like soundcloud.com/yourname.' };
    if (!contact) return { ok: false, error: 'Add a way to reach you.' };
    if (name.length > LIMITS.name || contact.length > LIMITS.contact || about.length > LIMITS.about) {
        return { ok: false, error: 'One of your answers is too long.' };
    }
    return { ok: true, fields: { name, link, contact, about } };
}

export const checkGrantRequest = (body: unknown, now: number, verify: Verify, type: string) =>
    checkSigned(body, now, verify, type);

export type SignedRequest = SignedUploadAuth;
