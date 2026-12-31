import { serverUrl } from '../native/platform';
import { generateNonce, signTransaction } from '@rougechain/sdk';
import * as ext from './extensionSigner';
import type { MarketSigner } from './marketplace';
import { UPLOAD_AUTH_TYPE, type SignedUploadAuth } from './uploadAuth';

const PINATA_API = 'https://api.pinata.cloud';

/** Auth headers for one upload session. */
export type PinAuth = Record<string, string>;

/**
 * Get upload auth for this wallet. The site's server function hands out a
 * short-lived, pin-only Pinata key after checking a wallet signature, so the
 * master Pinata key never ships to the browser any more.
 *
 * Local dev without `netlify dev`: set VITE_PINATA_JWT in .env.local. That
 * fallback only exists in dev builds and is stripped from production.
 */
export async function getUploadAuth(signer: MarketSigner): Promise<PinAuth> {
    if (import.meta.env.DEV) {
        const devJwt = import.meta.env.VITE_PINATA_JWT;
        if (devJwt && devJwt.includes('.') && devJwt !== 'your_pinata_jwt_here') {
            return { Authorization: `Bearer ${devJwt}` };
        }
    }
    const payload = {
        type: UPLOAD_AUTH_TYPE,
        from: signer.publicKey,
        timestamp: Date.now(),
        nonce: generateNonce(),
    };
    let signed: SignedUploadAuth;
    if (signer.isExtension) {
        signed = await ext.signAuthPayload(signer.publicKey, payload);
    } else {
        if (!signer.walletKeys) throw new Error('Connect a wallet to upload');
        signed = signTransaction(payload as never, signer.walletKeys.privateKey, signer.publicKey) as unknown as SignedUploadAuth;
    }
    let res: Response;
    try {
        res = await fetch(serverUrl('/.netlify/functions/pinata-key'), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(signed),
        });
    } catch {
        throw new Error("Couldn't reach the upload service. Check your connection and try again.");
    }
    const data = (await res.json().catch(() => ({}))) as { jwt?: string; error?: string };
    if (!res.ok || !data.jwt) throw new Error(data.error || `Upload service error (${res.status})`);
    return { Authorization: `Bearer ${data.jwt}` };
}

function getGateway(): string {
    let gw = import.meta.env.VITE_PINATA_GATEWAY || 'https://gateway.pinata.cloud/ipfs';
    // Normalize: ensure https:// prefix
    if (!gw.startsWith('http')) gw = `https://${gw}`;
    // Ensure /ipfs suffix for dedicated gateways
    if (!gw.includes('/ipfs')) gw = `${gw}/ipfs`;
    return gw;
}

/**
 * Pinata's Files v3 API rejects any `keyvalues` key or value that is 250+ characters
 * (a full ML-DSA-65 pubkey is ~3,900 chars, which is what broke track publishing). Coerce
 * every key/value to a string and cap it well under the limit so an oversized tag can never
 * fail the upload again. Empty keys are dropped.
 */
function sanitizeKeyvalues(kv?: Record<string, string>): Record<string, string> | undefined {
    if (!kv) return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(kv)) {
        const key = String(k).slice(0, 240);
        const val = String(v ?? '').slice(0, 240);
        if (key) out[key] = val;
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

/** Upload a single File to Pinata and return the IPFS CID + gateway URL */
export async function pinFile(
    file: File,
    name: string | undefined,
    keyvalues: Record<string, string> | undefined,
    headers: PinAuth,
): Promise<{ cid: string; url: string }> {
    const body = new FormData();
    body.append('file', file);

    const meta: Record<string, unknown> = {};
    if (name) meta.name = name;
    const kv = sanitizeKeyvalues(keyvalues); if (kv) meta.keyvalues = kv;
    if (Object.keys(meta).length > 0) {
        body.append('pinataMetadata', JSON.stringify(meta));
    }

    const res = await fetch(`${PINATA_API}/pinning/pinFileToIPFS`, {
        method: 'POST',
        headers,
        body,
    });

    if (!res.ok) {
        const text = await res.text();
        throw new Error(`Pinata upload failed (${res.status}): ${text}`);
    }

    const data = await res.json();
    const cid: string = data.IpfsHash;
    return { cid, url: `${getGateway()}/${cid}` };
}

/** Upload a JSON object to Pinata and return the IPFS CID + gateway URL */
export async function pinJson(
    json: Record<string, unknown>,
    name: string | undefined,
    keyvalues: Record<string, string> | undefined,
    headers: PinAuth,
): Promise<{ cid: string; url: string }> {

    const meta: Record<string, unknown> = {};
    if (name) meta.name = name;
    const kv = sanitizeKeyvalues(keyvalues); if (kv) meta.keyvalues = kv;

    const res = await fetch(`${PINATA_API}/pinning/pinJSONToIPFS`, {
        method: 'POST',
        headers: {
            ...headers,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            pinataContent: json,
            pinataMetadata: Object.keys(meta).length > 0 ? meta : undefined,
        }),
    });

    if (!res.ok) {
        const text = await res.text();
        throw new Error(`Pinata JSON upload failed (${res.status}): ${text}`);
    }

    const data = await res.json();
    const cid: string = data.IpfsHash;
    return { cid, url: `${getGateway()}/${cid}` };
}

/**
 * Upload multiple files as a single IPFS folder/directory.
 * Each file is placed at the given path within the directory.
 * Returns the directory CID — individual files are at `<dirCID>/<filename>`.
 *
 * Example:
 *   pinFolder('My Track', [
 *     { path: 'audio.mp3', file: audioFile },
 *     { path: 'cover.png', file: coverFile },
 *   ])
 *   → { cid: 'Qm...', url: 'https://gateway.pinata.cloud/ipfs/Qm...' }
 *   → audio at: url + '/audio.mp3'
 *   → cover at: url + '/cover.png'
 */
export async function pinFolder(
    folderName: string,
    files: { path: string; file: File }[],
    keyvalues: Record<string, string> | undefined,
    headers: PinAuth,
): Promise<{ cid: string; url: string; fileUrl: (path: string) => string; ipfsUri: (path: string) => string }> {
    const body = new FormData();

    // The folder name becomes a path segment in the IPFS retrieval URL, so it must be URL-safe.
    // A raw name with spaces / em-dash (e.g. "Artist — Title") produced a broken URL that failed
    // to load the audio and cover. Slugify for the path; the pretty name stays in pin metadata.
    const safeFolder =
        (folderName || 'assets')
            .normalize('NFKD')
            .replace(/[^a-zA-Z0-9._-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 80) || 'assets';

    for (const { path, file } of files) {
        // Pinata wraps files in a directory when each file has a path like `folder/filename`
        body.append('file', file, `${safeFolder}/${path}`);
    }

    const meta: Record<string, unknown> = { name: folderName };
    const kv = sanitizeKeyvalues(keyvalues); if (kv) meta.keyvalues = kv;
    body.append('pinataMetadata', JSON.stringify(meta));

    body.append(
        'pinataOptions',
        JSON.stringify({ wrapWithDirectory: true }),
    );

    const res = await fetch(`${PINATA_API}/pinning/pinFileToIPFS`, {
        method: 'POST',
        headers,
        body,
    });

    if (!res.ok) {
        const text = await res.text();
        throw new Error(`Pinata folder upload failed (${res.status}): ${text}`);
    }

    const data = await res.json();
    const cid: string = data.IpfsHash;
    const gateway = getGateway();
    const baseUrl = `${gateway}/${cid}/${safeFolder}`;

    return {
        cid,
        url: baseUrl,
        fileUrl: (path: string) => `${baseUrl}/${path}`,
        /** Gateway-independent ipfs:// URI of a file in the folder. */
        ipfsUri: (path: string) => `ipfs://${cid}/${safeFolder}/${path}`,
    };
}
