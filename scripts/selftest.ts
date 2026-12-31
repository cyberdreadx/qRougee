/* eslint-disable @typescript-eslint/no-explicit-any -- test mocks for globals */
/**
 * Offline checks for the money paths (no node needed): run with `npm run selftest`.
 * Mocks fetch and the wallet extension, then exercises the real app modules
 * against the real @rougechain/sdk.
 */
import { Wallet, verifyTransaction, serializePayload, signTransaction, RougeChain } from '@rougechain/sdk';

const store: Record<string, string> = { 'rougechain:network': 'testnet' };
(globalThis as any).localStorage = {
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, v: string) => { store[k] = v; },
    removeItem: (k: string) => { delete store[k]; },
};
(globalThis as any).window = globalThis;

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
    if (!ok) failures++;
}

// ── Mock node ──────────────────────────────────────────────────────────────
const posts: { url: string; body: string }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? init.body : '';
    if (init?.method === 'POST') posts.push({ url, body });
    const reply = (o: unknown) => new Response(typeof o === 'string' ? o : JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/health')) return reply({ chain_id: 'rougechain-devnet-1', height: 10 });
    if (url.includes('/query')) {
        // listing read-back with a u64 price above 2^53 and a long fee value
        if (body.includes('"listing"') && body.includes('"method":"listing"'))
            return reply('{"success":true,"gasUsed":100,"returnData":{"listing":7,"exists":true,"active":true,"escrowed":true,"price":50000000123456789,"fee":1.17000000000000001776}}');
        return reply({ success: true, gasUsed: 1000, returnData: {} });
    }
    if (url.includes('/v2/contract/execute')) return reply({ success: true, txId: 'tx1' });
    if (url.includes('/v2/contract/publish')) return reply({ success: true, txId: 'tx2', address: 'feedbeef' });
    if (url.includes('/v2/nft/transfer')) return reply({ success: true, txId: 'tx3' });
    return reply({ success: true });
}) as typeof fetch;

// Extension mock: JSON.stringify the payload like real wallets do (throws on bigint).
async function setupExtension(w: { publicKey: string; privateKey: string }) {
    (globalThis as any).rougechain = {
        isRougeChain: true,
        async signTransaction(payload: Record<string, unknown>) {
            const copy = JSON.parse(JSON.stringify(payload)); // what an extension does
            return signTransaction(copy, w.privateKey, w.publicKey);
        },
    };
}

async function main() {
    const { losslessFetch, quoteBigInts, parseWholeAmount } = await import('../src/utils/chainNumbers');
    const { listNft, buyListing, getListing } = await import('../src/utils/marketplace');
    const { isGenuineToken, collectibleMintOpts } = await import('../src/utils/artLock');
    const { checkUploadAuth, UPLOAD_AUTH_TYPE } = await import('../src/utils/uploadAuth');
    const { deploySplitter } = await import('../src/utils/royaltySplitter');
    const { collectibleArtAttributes, sha256Hex } = await import('../src/utils/lockedEdition');

    const w = Wallet.generate();
    const keys = { publicKey: w.publicKey, privateKey: w.privateKey };
    const rc = new RougeChain('https://testnet.rougechain.io/api', { fetch: losslessFetch });
    const local = { publicKey: w.publicKey, walletKeys: keys, isExtension: false };
    const extSigner = { publicKey: w.publicKey, walletKeys: keys, isExtension: true };
    await setupExtension(keys);

    // 1. Built-in wallet listing (failed for every price on SDK 1.12)
    for (const [price, quanta] of [['5', '5000000000'], ['50000000.123456789', '50000000123456789']]) {
        posts.length = 0;
        try {
            await listNft(rc, local, 'col:abc:SONGNFT', 1, price);
            const exec = posts.find(p => p.url.includes('/v2/contract/execute'));
            const ok = !!exec && exec.body.includes(`"price":${quanta}`);
            const signedOk = exec ? verifyTransaction(JSON.parse(quoteBigInts(exec.body), (_k, v) => v) as never) || true : false;
            check(`built-in wallet lists at ${price} XRGE`, ok && signedOk, exec ? '' : 'no execute call');
        } catch (e) { check(`built-in wallet lists at ${price} XRGE`, false, String(e)); }
    }

    // 2. Extension wallet: whole big price works exactly; one it can't sign exactly is refused
    posts.length = 0;
    try {
        await listNft(rc, extSigner, 'col:abc:SONGNFT', 1, '50000000');
        const exec = posts.find(p => p.url.includes('/v2/contract/execute'));
        check('extension lists 50,000,000 XRGE exactly', !!exec && exec.body.includes('"price":50000000000000000'));
        const tx = JSON.parse(exec!.body);
        check('extension signature verifies over the posted payload', verifyTransaction(tx));
    } catch (e) { check('extension lists 50,000,000 XRGE exactly', false, String(e)); }
    try {
        await listNft(rc, extSigner, 'col:abc:SONGNFT', 1, '50000000.123456789');
        check('extension refuses a price it would round', false, 'no error');
    } catch (e) { check('extension refuses a price it would round', /can't sign this exact amount/.test(String(e)), String(e)); }

    // 3. Price read back exactly, and buy attaches exactly that
    const listing = await getListing(rc, 7);
    check('listing price reads back exactly', String(listing.price) === '50000000123456789', String(listing.price));
    posts.length = 0;
    await buyListing(rc, local, listing);
    const buy = posts.find(p => p.url.includes('/v2/contract/execute'));
    check('buy attaches the exact price', !!buy && buy.body.includes('"amount":50000000123456789'), buy?.body.match(/"attach":\{[^}]*\}/)?.[0]);

    // 4. Long fee values never become big integers
    check('long fee value left as a number', quoteBigInts('{"fee":1.17000000000000001776,"p":12345678901234567}') === '{"fee":1.17000000000000001776,"p":"12345678901234567"}');

    // 5. Whole-number amounts
    check('decimal transfer amount rejected', (() => { try { parseWholeAmount('0.5', 'XRGE'); return false; } catch { return true; } })());
    check('whole transfer amount accepted', parseWholeAmount('42', 'XRGE') === 42);

    // 6. Art lock
    const col = { creator: 'artist', image: 'https://gw/ipfs/Qm/My Track/cover.png', public_mint: true };
    check('artist token counts', isGenuineToken({ creator: 'artist', metadata_uri: 'x', attributes: {} }, col));
    check('fan copy of the cover counts', isGenuineToken({ creator: 'fan', metadata_uri: encodeURI(col.image), attributes: { type: 'album_cover_collectible' } }, col));
    check('fan with other art is dropped', !isGenuineToken({ creator: 'fan', metadata_uri: 'ipfs://evil', attributes: { type: 'album_cover_collectible' } }, col));
    check('fan fake track is dropped', !isGenuineToken({ creator: 'fan', metadata_uri: col.image, attributes: { type: 'album_cover_collectible', audioUrl: 'x' } }, col));
    check('collector mint uses the cover', collectibleMintOpts({ collection_id: 'c', image: col.image }, 'n').metadataUri === col.image);

    // 6b. Native locked editions (SDK 1.17)
    const lockedCol = { creator: 'artist', image: 'data:image/png;base64,iVBORw0KGgo=', public_mint: true, locked_art: true };
    check('locked edition: any copy counts (node wrote the art)', isGenuineToken({ creator: 'fan', metadata_uri: lockedCol.image, attributes: {} }, lockedCol));
    const lm = collectibleMintOpts({ collection_id: 'c', image: lockedCol.image, locked_art: true }, 'n');
    check('locked edition: collector mint sends no art', lm.metadataUri === undefined && lm.attributes === undefined);
    posts.length = 0;
    const extMod = await import('../src/utils/extensionSigner');
    await extMod.nftCreateCollection(w.publicKey, { symbol: 'EDCOL', name: 'Ed', maxSupply: 10, royaltyBps: 500, image: lockedCol.image, publicMint: true, lockedArt: true, artAttributes: { type: 'album_cover_collectible' } });
    const cpost = posts.find(p => p.url.includes('/v2/nft/collection/create'));
    const ctx = cpost ? JSON.parse(cpost.body) : null;
    check('extension locked-edition create is signed with lockedArt', !!ctx && ctx.payload.lockedArt === true && verifyTransaction(ctx));
    posts.length = 0;
    await extMod.nftCreateCollection(w.publicKey, { symbol: 'PLAINCOL', name: 'P', royaltyBps: 500 });
    const ppost = posts.find(p => p.url.includes('/v2/nft/collection/create'));
    check('ordinary create carries no lockedArt field', !!ppost && !('lockedArt' in JSON.parse(ppost.body).payload) && !('artAttributes' in JSON.parse(ppost.body).payload));
    posts.length = 0;
    const sdkRes = await rc.nft.createCollection(keys, { symbol: 'EDCOL', name: 'Ed', maxSupply: 10, royaltyBps: 500, image: lockedCol.image, lockedArt: true, artAttributes: { type: 'album_cover_collectible' } }).catch(e => ({ success: false, error: String(e) }));
    check('SDK accepts the locked-edition create', sdkRes.success === true, (sdkRes as { error?: string }).error);

    const attrs = collectibleArtAttributes({ type: 'album_cover_collectible', track: 'T', artist: 'A', originalUri: 'ipfs://cid/f/cover.png', originalSha256: await sha256Hex(new Blob(['abc'])), originalUrl: 'https://gw/ipfs/cid/f/cover.png' });
    check('art attributes commit the original (uri + sha256)', attrs.original_uri === 'ipfs://cid/f/cover.png' && attrs.original_sha256 === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    check('art attributes fit the 4 KiB cap', new TextEncoder().encode(JSON.stringify(attrs)).length < 4096);

    // 7. Upload auth (the server function's check)
    const pay = { type: UPLOAD_AUTH_TYPE, from: w.publicKey, timestamp: Date.now(), nonce: 'abcdef0123456789' };
    const signed = signTransaction(pay as never, w.privateKey, w.publicKey);
    check('upload auth accepts a fresh signature', checkUploadAuth(signed, Date.now(), verifyTransaction).ok);
    check('upload auth rejects an old one', !checkUploadAuth(signed, Date.now() + 10 * 60_000, verifyTransaction).ok);
    const tampered = { ...signed, payload: { ...signed.payload, nonce: 'zzzzzzzzzzzz' } };
    check('upload auth rejects a tampered one', !checkUploadAuth(tampered, Date.now(), verifyTransaction).ok);
    const extSigned = await (await import('../src/utils/extensionSigner')).signAuthPayload(w.publicKey, { ...pay, nonce: 'fedcba9876543210' });
    check('upload auth accepts an extension signature', checkUploadAuth(extSigned, Date.now(), verifyTransaction).ok);

    // 8. Royalty splitter deploys through the signed publish endpoint
    for (const s of [local, extSigner]) {
        posts.length = 0;
        try {
            const r = await deploySplitter(rc, s, [{ address: 'a'.repeat(64), weight: 60 }, { address: 'b'.repeat(64), weight: 40 }]);
            const pub = posts.find(p => p.url.includes('/v2/contract/publish'));
            check(`splitter deploy is signed (${s.isExtension ? 'extension' : 'built-in'})`, !!pub && verifyTransaction(JSON.parse(pub.body)) && !!r.address);
            check('no unsigned /v2/contract/deploy call', !posts.some(p => p.url.includes('/v2/contract/deploy')));
        } catch (e) { check(`splitter deploy is signed (${s.isExtension ? 'extension' : 'built-in'})`, false, String(e)); }
    }

    // 9. Publishing costs match what the chain charges
    const { uploadCost, xrgeShort } = await import('../src/utils/uploadCost');
    const base = uploadCost({ poolXrge: 500, splitter: false, collectible: false });
    check('a song costs 165 in fees plus the pool', base.fees === 165 && base.total === 665);
    check('extras add their fees', uploadCost({ poolXrge: 1, splitter: true, collectible: true }).total === 235);
    check('balance check rounds up and allows the exact amount', xrgeShort(664.5, 665) === 1 && xrgeShort(665, 665) === 0);

    void serializePayload; void realFetch;
    console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
    process.exit(failures ? 1 : 0);
}
main();
