/**
 * Hands the browser a short-lived, upload-only Pinata key.
 *
 * The master Pinata JWT used to be baked into the client bundle (VITE_PINATA_*),
 * where anyone could read it from the site's JS and use or wipe the account.
 * Now it lives only here, as the server-side env var PINATA_JWT, and the
 * browser gets a scoped key that can only pin (no unpin, no listing) and dies
 * after a few uses.
 *
 * The request must carry a fresh RougeChain wallet signature (ML-DSA-65) over
 * { type: "qrougee_upload_auth", from, timestamp, nonce }, so the endpoint isn't
 * an anonymous free pinning service.
 */
import { verifyTransaction } from '@rougechain/sdk';
import { withAppAccess } from '../cors';
import { checkUploadAuth } from '../../src/utils/uploadAuth';

const PINATA_KEYS = 'https://api.pinata.cloud/users/generateApiKey';
/** pinFolder + pinJson per track, with one retry of each. */
const MAX_USES = 4;

function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
}

const handler = async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return json(405, { error: 'POST only' });
    const master = process.env.PINATA_JWT;
    if (!master) return json(500, { error: 'Uploads are not configured on this site (PINATA_JWT missing).' });

    let body: unknown;
    try { body = await req.json(); } catch { return json(400, { error: 'Bad JSON' }); }

    const check = checkUploadAuth(body, Date.now(), verifyTransaction);
    if (!check.ok) return json(401, { error: check.error });

    const res = await fetch(PINATA_KEYS, {
        method: 'POST',
        headers: { Authorization: `Bearer ${master}`, 'content-type': 'application/json' },
        body: JSON.stringify({
            keyName: `qrougee-upload-${check.from.slice(0, 12)}-${Date.now()}`,
            maxUses: MAX_USES,
            // Pinata rejects `admin` alongside `endpoints` ("must not exist
            // simultaneously"); listing endpoints alone makes a scoped key.
            permissions: {
                endpoints: { pinning: { pinFileToIPFS: true, pinJSONToIPFS: true } },
            },
        }),
    });
    if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 300);
        console.error('Pinata key error', res.status, detail);
        // Pinata's own reason (e.g. the master key lacks admin scope). It never
        // contains the key itself, and without it a misconfiguration is a guess.
        return json(502, { error: `Pinata refused to issue an upload key (${res.status}): ${detail || 'no details'}` });
    }
    const data = (await res.json()) as { JWT?: string };
    if (!data.JWT) return json(502, { error: 'Pinata returned no upload key.' });
    return json(200, { jwt: data.JWT, maxUses: MAX_USES });
};

export default withAppAccess(handler);
