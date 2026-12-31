/**
 * Artist applications for free XRGE.
 *
 * GET  -> how many are waiting (a number, nothing else)
 * POST -> a wallet-signed request:
 *   qrougee_artist_apply    anyone: one application per wallet
 *   qrougee_grants_list     owner only: read them
 *   qrougee_grants_resolve  owner only: approve, decline or delete one
 *
 * Nothing here moves money: the owner sends the XRGE from their own wallet.
 */
import { getStore } from '@netlify/blobs';
import { verifyTransaction } from '@rougechain/sdk';
import { withAppAccess } from '../cors';
import { pubkeyToAddress } from '../../src/utils/address';
import {
    APPLY_TYPE, GRANTS_OWNER, LIST_TYPE, RESOLVE_TYPE,
    checkApplication, checkGrantRequest, type Application,
} from '../../src/utils/grants';

/** Stop taking more than anyone could listen to. */
const MAX_WAITING = 300;
const MAX_BODY = 40_000;

export const config = {
    path: '/api/artist-grants',
    rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};

function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
}

const handler = async (req: Request): Promise<Response> => {
    const store = getStore({ name: 'artist-grants', consistency: 'strong' });
    const keys = async (prefix: string) => (await store.list({ prefix })).blobs.map(b => b.key);
    const read = (key: string) => store.get(key, { type: 'json' }) as Promise<Application | null>;

    if (req.method === 'GET') return json(200, { waiting: (await keys('pending/')).length });
    if (req.method !== 'POST') return json(405, { error: 'GET or POST only' });

    let body: { payload?: Record<string, unknown> };
    try {
        const raw = await req.text();
        if (raw.length > MAX_BODY) return json(413, { error: 'Too much text.' });
        body = JSON.parse(raw);
    } catch {
        return json(400, { error: 'Bad JSON' });
    }
    const type = String(body?.payload?.type ?? '');
    if (![APPLY_TYPE, LIST_TYPE, RESOLVE_TYPE].includes(type)) return json(400, { error: 'Unknown request' });
    const signed = checkGrantRequest(body, Date.now(), verifyTransaction, type);
    if (!signed.ok) return json(401, { error: signed.error });
    const payload = body.payload!;
    const address = await pubkeyToAddress(signed.from);

    if (type === APPLY_TYPE) {
        const checked = checkApplication(payload);
        if (!checked.ok) return json(400, { error: checked.error });
        if (await read(`done/${address}`)) return json(409, { error: 'This wallet has already applied.' });
        if ((await keys('pending/')).length >= MAX_WAITING) {
            return json(503, { error: "We're catching up on applications. Please try again in a few days." });
        }
        const app: Application = { ...checked.fields, address, at: Date.now(), status: 'pending' };
        const { modified } = await store.setJSON(`pending/${address}`, app, { onlyIfNew: true });
        if (!modified) return json(409, { error: 'This wallet has already applied.' });
        return json(200, { ok: true });
    }

    if (address !== GRANTS_OWNER) return json(403, { error: "This wallet can't see applications." });

    if (type === LIST_TYPE) {
        const all = await Promise.all([...await keys('pending/'), ...await keys('done/')].map(read));
        const apps = all.filter((a): a is Application => !!a).sort((a, b) => b.at - a.at);
        return json(200, { applications: apps });
    }

    const target = String(payload.address ?? '');
    const action = String(payload.action ?? '');
    const pendingKey = `pending/${target}`;
    const doneKey = `done/${target}`;
    if (action === 'delete') {
        await Promise.all([store.delete(pendingKey), store.delete(doneKey)]);
        return json(200, { ok: true });
    }
    if (action !== 'approved' && action !== 'declined') return json(400, { error: 'Unknown action' });
    const app = (await read(pendingKey)) ?? (await read(doneKey));
    if (!app) return json(404, { error: 'That application is gone.' });
    await store.setJSON(doneKey, { ...app, status: action });
    await store.delete(pendingKey);
    return json(200, { ok: true });
};

export default withAppAccess(handler);
