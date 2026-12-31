import { generateNonce, signTransaction } from '@rougechain/sdk';
import { serverUrl } from '../native/platform';
import * as ext from './extensionSigner';
import type { MarketSigner } from './marketplace';
import { APPLY_TYPE, LIST_TYPE, RESOLVE_TYPE, type Application, type ApplicationFields } from './grants';

const URL_PATH = serverUrl('/api/artist-grants');

async function send<T>(signer: MarketSigner, type: string, fields: Record<string, unknown> = {}): Promise<T> {
    const payload = { ...fields, type, from: signer.publicKey, timestamp: Date.now(), nonce: generateNonce() };
    let signed: unknown;
    if (signer.isExtension) {
        signed = await ext.signAuthPayload(signer.publicKey, payload);
    } else {
        if (!signer.walletKeys) throw new Error('Connect your wallet first.');
        signed = signTransaction(payload as never, signer.walletKeys.privateKey, signer.publicKey);
    }
    let res: Response;
    try {
        res = await fetch(URL_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(signed),
        });
    } catch {
        throw new Error("Couldn't connect. Check your internet and try again.");
    }
    const data = await res.json().catch(() => null) as (T & { error?: string }) | null;
    if (!res.ok || !data) {
        throw new Error(data?.error || (res.status === 429 ? 'Too many tries. Wait a minute.' : 'Something went wrong. Try again.'));
    }
    return data;
}

export const applyForXrge = (s: MarketSigner, f: ApplicationFields) =>
    send<{ ok: true }>(s, APPLY_TYPE, { ...f });
export const listApplications = async (s: MarketSigner) =>
    (await send<{ applications: Application[] }>(s, LIST_TYPE)).applications;
export const resolveApplication = (s: MarketSigner, address: string, action: 'approved' | 'declined' | 'delete') =>
    send<{ ok: true }>(s, RESOLVE_TYPE, { address, action });

/** How many applications are waiting. 0 when it can't be read. */
export async function countWaiting(): Promise<number> {
    try {
        const res = await fetch(URL_PATH);
        return res.ok ? Number((await res.json()).waiting) || 0 : 0;
    } catch {
        return 0;
    }
}
