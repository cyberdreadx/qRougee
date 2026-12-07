/**
 * Extension signing bridge for qRougee.
 *
 * When connected via Qwalla dApp browser or the browser extension, the private
 * key stays in the extension. This module constructs transaction payloads,
 * routes signing through window.rougechain.signTransaction(), and submits
 * the signed transactions to the node API.
 *
 * Provides drop-in replacements for @rougechain/sdk write methods.
 */

import { stringifyJson } from '@rougechain/sdk';
import { getApiBase } from '../config/network';
import { wireNumbers, hasBigInt, parseJsonExact, MAX_QUANTA } from './chainNumbers';

// ── Helpers ───────────────────────────────────────────────────────

function bytesToHex(bytes: Uint8Array): string {
    return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

function generateNonce(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return bytesToHex(bytes);
}

interface Payload {
    [key: string]: unknown;
    from: string;
    timestamp: number;
    nonce: string;
}

interface SignedTx {
    payload: Payload;
    signature: string;
    public_key: string;
}

type ApiResult = { success: boolean; error?: string; data?: unknown };

/** Shape of the result returned by the extension's signTransaction(). */
interface ExtensionSignResult {
    signature?: string;
    payload?: Payload;
    public_key?: string;
}

interface RougeChainProvider {
    isRougeChain?: boolean;
    signTransaction(payload: Payload): Promise<ExtensionSignResult>;
}

function getProvider(): RougeChainProvider | null {
    const p = (window as unknown as { rougechain?: RougeChainProvider }).rougechain;
    return p?.isRougeChain ? p : null;
}

function errMessage(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

async function signPayload(payload: Payload, publicKey: string): Promise<SignedTx> {
    const provider = getProvider();
    if (!provider) throw new Error('RougeChain wallet extension not available');

    // Extensions JSON.stringify the payload, which throws on bigint. Integers a
    // double holds exactly go back to plain numbers (same signed bytes); anything
    // larger can't be signed exactly by the extension, so refuse instead of
    // letting it round to a different amount.
    payload = wireNumbers(payload);
    if (hasBigInt(payload)) {
        throw new Error("Your wallet extension can't sign this exact amount yet. Use a whole-XRGE amount (or fewer decimals), or the built-in wallet.");
    }

    let result: ExtensionSignResult;
    try {
        result = await provider.signTransaction(payload);
    } catch (e: unknown) {
        throw new Error(`Wallet signing rejected: ${errMessage(e)}`);
    }
    if (!result?.signature) {
        throw new Error('Wallet did not return a signature — was the request approved?');
    }

    // The node verifies the signature by re-serializing the submitted payload
    // canonically (sortKeysDeep → JSON → ML-DSA-65). So we must submit the exact
    // payload the extension signed, plus the key it signed with. Extensions
    // return these on the result; fall back to our copies only if absent. Never
    // submit our pre-sign `payload` when the extension returned its own — if it
    // normalized any field, the bytes would differ and verification would fail.
    return {
        payload: result.payload ?? payload,
        signature: result.signature,
        public_key: result.public_key ?? publicKey,
    };
}

async function submitSigned(endpoint: string, signedTx: SignedTx): Promise<ApiResult> {
    let res: Response;
    try {
        res = await fetch(`${getApiBase()}${endpoint}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: stringifyJson(signedTx),
        });
    } catch (e: unknown) {
        throw new Error(`Network error: ${errMessage(e) || 'could not reach node'}`);
    }
    let data: { success?: boolean; error?: string; [key: string]: unknown };
    try {
        data = parseJsonExact(await res.text());
    } catch {
        throw new Error(`Node returned ${res.status} with non-JSON response`);
    }
    if (!res.ok || !data.success) {
        return { success: false, error: data.error || `Node error (${res.status})`, data };
    }
    return { success: true, error: undefined, data };
}

async function signAndSubmit(endpoint: string, payload: Payload, publicKey: string): Promise<ApiResult> {
    const signedTx = await signPayload(payload, publicKey);
    return submitSigned(endpoint, signedTx);
}

// ── Smart contract calls (GAME_READY) ─────────────────────────────
//
// Contract calls are signed CLIENT-SIDE and submitted to /v2/contract/execute
// (the old node-signed /v2/contract/call is deprecated). We build the exact
// payload the SDK's createSignedContractCall produces — type "contract_call"
// plus the chainId applyChainId adds — have the extension sign it, and submit
// the signed tx. Payable calls (e.g. marketplace `buy`) carry an attached
// payment { symbol, amount } (amount in quanta for XRGE).

const CONTRACT_MAX_GAS = 10_000_000;

function suggestGasLimit(gasUsed: number): number {
    return Math.min(Math.ceil((Number(gasUsed) || 0) * 1.5) + 1000, CONTRACT_MAX_GAS);
}

let cachedChainId: string | undefined;
async function getChainId(): Promise<string | undefined> {
    if (cachedChainId) return cachedChainId;
    try {
        const res = await fetch(`${getApiBase()}/health`);
        const data = await res.json();
        if (typeof data?.chain_id === 'string' && data.chain_id) {
            cachedChainId = data.chain_id;
            return cachedChainId;
        }
    } catch { /* node unreachable — sign without chainId and let the node decide */ }
    return undefined;
}

export interface ContractAttach {
    symbol: string;
    amount: number | bigint | string;
}

/**
 * Attached payment, exact. Amounts that fit a JS number stay numbers; bigger
 * ones stay bigint (the SDK path posts them exactly; the extension path refuses
 * them in signPayload rather than rounding).
 */
function normalizeAttach(attach: ContractAttach): { symbol: string; amount: number | bigint } {
    const symbol = String(attach.symbol).trim().toUpperCase();
    const raw = attach.amount;
    let q: bigint;
    if (typeof raw === 'bigint') q = raw;
    else if (typeof raw === 'number' && Number.isSafeInteger(raw)) q = BigInt(raw);
    else if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) q = BigInt(raw.trim());
    else throw new Error('Payment amount must be a positive integer (quanta for XRGE).');
    if (q <= 0n || q > MAX_QUANTA) throw new Error('Payment amount must be a positive integer (quanta for XRGE).');
    return { symbol, amount: q <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(q) : q };
}

type QueryBody = { success?: boolean; error?: string | null; returnData?: unknown; gasUsed?: number; events?: unknown[] };

export interface ContractQueryResult {
    success: boolean;
    error?: string | null;
    returnData?: unknown;
    gasUsed?: number;
    events?: unknown[];
}

/** Free, read-only contract query (no wallet / signature needed). */
export async function contractQuery(
    contractAddr: string,
    method: string,
    args: unknown = {},
    caller?: string,
    attach?: ContractAttach,
): Promise<ContractQueryResult> {
    const body: Record<string, unknown> = { method, args };
    if (caller) body.caller = caller;
    if (attach) body.attach = normalizeAttach(attach);
    try {
        const res = await fetch(
            `${getApiBase()}/contract/${encodeURIComponent(contractAddr.trim().toLowerCase())}/query`,
            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: stringifyJson(body) },
        );
        const data = await res.text().then(t => parseJsonExact<QueryBody>(t)).catch((): QueryBody => ({}));
        return {
            success: data.success === true,
            error: data.error,
            returnData: data.returnData,
            gasUsed: Number(data.gasUsed ?? 0),
            events: data.events ?? [],
        };
    } catch (e: unknown) {
        return { success: false, error: errMessage(e) || 'query failed' };
    }
}

/** Signed contract call through the extension. Payable via `opts.attach`. */
export async function contractCall(
    publicKey: string,
    contractAddr: string,
    method: string,
    args: unknown = {},
    opts: { attach?: ContractAttach; gasLimit?: number } = {},
): Promise<ApiResult & { txId?: string }> {
    const addr = contractAddr.trim().toLowerCase();
    const attach = opts.attach ? normalizeAttach(opts.attach) : undefined;

    // Estimate gas + dry-run reject, mirroring the SDK (query with caller + attach).
    let gasLimit = opts.gasLimit;
    if (gasLimit === undefined) {
        const q = await contractQuery(addr, method, args, publicKey, opts.attach);
        if (!q.success) return { success: false, error: q.error || 'call would fail' };
        gasLimit = suggestGasLimit(q.gasUsed ?? 0);
    }

    const chainId = await getChainId();
    const payload: Payload = {
        type: 'contract_call',
        from: publicKey,
        contractAddr: addr,
        method,
        args: args ?? {},
        gasLimit,
        ...(attach ? { attach } : {}),
        ...(chainId ? { chainId } : {}),
        timestamp: Date.now(),
        nonce: generateNonce(),
    };
    const r = await signAndSubmit('/v2/contract/execute', payload, publicKey);
    return { ...r, txId: (r.data as { txId?: string } | undefined)?.txId };
}

// ── NFT Operations ────────────────────────────────────────────────

export async function nftCreateCollection(
    publicKey: string,
    opts: {
        symbol: string; name: string; maxSupply?: number; royaltyBps: number;
        royaltyRecipient?: string;
        description?: string; image?: string;
        publicMint?: boolean; mintPrice?: number;
        tokenGateSymbol?: string; tokenGateAmount?: number; discountPct?: number;
        lockedArt?: boolean; artAttributes?: unknown;
    }
): Promise<ApiResult> {
    const payload: Payload = {
        type: 'nft_create_collection',
        from: publicKey,
        symbol: opts.symbol,
        name: opts.name,
        fee: 50,
        ...(opts.maxSupply != null ? { maxSupply: opts.maxSupply } : {}),
        royaltyBps: opts.royaltyBps,
        ...(opts.royaltyRecipient ? { royaltyRecipient: opts.royaltyRecipient } : {}),
        ...(opts.description ? { description: opts.description } : {}),
        ...(opts.image ? { image: opts.image } : {}),
        ...(opts.publicMint != null ? { publicMint: opts.publicMint } : {}),
        ...(opts.mintPrice != null ? { mintPrice: opts.mintPrice } : {}),
        ...(opts.tokenGateSymbol ? { tokenGateSymbol: opts.tokenGateSymbol } : {}),
        ...(opts.tokenGateAmount != null ? { tokenGateAmount: opts.tokenGateAmount } : {}),
        ...(opts.discountPct != null ? { discountPct: opts.discountPct } : {}),
        // Native locked edition (omitted when unset, like the SDK, so other signatures are unchanged).
        ...(opts.lockedArt ? { lockedArt: true } : {}),
        ...(opts.lockedArt && opts.artAttributes != null ? { artAttributes: opts.artAttributes } : {}),
        timestamp: Date.now(),
        nonce: generateNonce(),
    };
    return signAndSubmit('/v2/nft/collection/create', payload, publicKey);
}

export async function nftMint(
    publicKey: string,
    opts: { collectionId: string; name: string; metadataUri?: string; attributes?: Record<string, unknown> }
): Promise<ApiResult> {
    const payload: Payload = {
        type: 'nft_mint',
        from: publicKey,
        collectionId: opts.collectionId,
        name: opts.name,
        fee: 5,
        // Omitted for a native locked edition (the node writes the art).
        ...(opts.metadataUri ? { metadataUri: opts.metadataUri } : {}),
        ...(opts.attributes ? { attributes: opts.attributes } : {}),
        timestamp: Date.now(),
        nonce: generateNonce(),
    };
    return signAndSubmit('/v2/nft/mint', payload, publicKey);
}

// ── Token Operations ──────────────────────────────────────────────

export async function createToken(
    publicKey: string,
    opts: { name: string; symbol: string; totalSupply: number; image?: string }
): Promise<ApiResult> {
    const payload: Payload = {
        type: 'create_token',
        from: publicKey,
        token_name: opts.name,
        token_symbol: opts.symbol,
        initial_supply: Math.floor(opts.totalSupply),
        fee: 10,
        ...(opts.image ? { image: opts.image } : {}),
        timestamp: Date.now(),
        nonce: generateNonce(),
    };
    return signAndSubmit('/v2/token/create', payload, publicKey);
}

export async function transfer(
    publicKey: string,
    opts: { to: string; amount: number; token?: string }
): Promise<ApiResult> {
    const payload: Payload = {
        type: 'transfer',
        from: publicKey,
        to: opts.to,
        amount: opts.amount,
        fee: 1,
        token: opts.token || 'XRGE',
        timestamp: Date.now(),
        nonce: generateNonce(),
    };
    return signAndSubmit('/v2/transfer', payload, publicKey);
}

// ── DEX Operations ────────────────────────────────────────────────

export async function dexSwap(
    publicKey: string,
    opts: { tokenIn: string; tokenOut: string; amountIn: number; minAmountOut: number }
): Promise<ApiResult> {
    const payload: Payload = {
        type: 'swap',
        from: publicKey,
        token_in: opts.tokenIn,
        token_out: opts.tokenOut,
        amount_in: Math.floor(opts.amountIn),
        min_amount_out: Math.floor(opts.minAmountOut),
        timestamp: Date.now(),
        nonce: generateNonce(),
    };
    return signAndSubmit('/v2/swap/execute', payload, publicKey);
}

export async function dexCreatePool(
    publicKey: string,
    opts: { tokenA: string; tokenB: string; amountA: number; amountB: number }
): Promise<ApiResult> {
    const payload: Payload = {
        type: 'create_pool',
        from: publicKey,
        token_a: opts.tokenA,
        token_b: opts.tokenB,
        amount_a: Math.floor(opts.amountA),
        amount_b: Math.floor(opts.amountB),
        timestamp: Date.now(),
        nonce: generateNonce(),
    };
    return signAndSubmit('/v2/pool/create', payload, publicKey);
}

// ── Social Operations ─────────────────────────────────────────────

export async function socialRecordPlay(publicKey: string, trackId: string): Promise<ApiResult> {
    const payload: Payload = { from: publicKey, trackId, timestamp: Date.now(), nonce: generateNonce() };
    return signAndSubmit('/v2/social/play', payload, publicKey);
}

export async function socialToggleLike(publicKey: string, trackId: string): Promise<ApiResult> {
    const payload: Payload = { from: publicKey, trackId, timestamp: Date.now(), nonce: generateNonce() };
    return signAndSubmit('/v2/social/like', payload, publicKey);
}

export async function socialPostComment(publicKey: string, trackId: string, body: string): Promise<ApiResult> {
    const payload: Payload = { from: publicKey, trackId, body, timestamp: Date.now(), nonce: generateNonce() };
    return signAndSubmit('/v2/social/comment', payload, publicKey);
}

export async function socialDeleteComment(publicKey: string, commentId: string): Promise<ApiResult> {
    const payload: Payload = { from: publicKey, commentId, timestamp: Date.now(), nonce: generateNonce() };
    return signAndSubmit('/v2/social/comment/delete', payload, publicKey);
}

export async function socialToggleFollow(publicKey: string, artistPubkey: string): Promise<ApiResult> {
    const payload: Payload = { from: publicKey, artistPubkey, timestamp: Date.now(), nonce: generateNonce() };
    return signAndSubmit('/v2/social/follow', payload, publicKey);
}

export async function socialCreatePost(publicKey: string, body: string, replyToId?: string): Promise<ApiResult> {
    const payload: Payload = {
        from: publicKey, body, timestamp: Date.now(), nonce: generateNonce(),
        ...(replyToId ? { replyToId } : {}),
    };
    return signAndSubmit('/v2/social/post', payload, publicKey);
}

export async function socialDeletePost(publicKey: string, postId: string): Promise<ApiResult> {
    const payload: Payload = { from: publicKey, postId, timestamp: Date.now(), nonce: generateNonce() };
    return signAndSubmit('/v2/social/post/delete', payload, publicKey);
}

export async function socialHideTrack(publicKey: string, trackId: string, hidden: boolean): Promise<ApiResult> {
    const payload: Payload = { from: publicKey, trackId, hidden, timestamp: Date.now(), nonce: generateNonce() };
    return signAndSubmit('/v2/social/hide-track', payload, publicKey);
}

export async function nftBurn(publicKey: string, collectionId: string, tokenId: string | number): Promise<ApiResult> {
    const payload: Payload = {
        // tokenId MUST be a JSON number — the node reads it with as_u64(); a
        // string falls back to token 0 and the call fails with "NFT not found".
        type: 'nft_burn', from: publicKey, collectionId, tokenId: Number(tokenId), fee: 1,
        timestamp: Date.now(), nonce: generateNonce(),
    };
    return signAndSubmit('/v2/nft/burn', payload, publicKey);
}

export async function nftTransfer(
    publicKey: string,
    collectionId: string,
    tokenId: string | number,
    to: string,
    salePrice?: number
): Promise<ApiResult> {
    const payload: Payload = {
        // tokenId MUST be a JSON number — the node reads it with as_u64(); a
        // string falls back to token 0 and the call fails with "NFT not found".
        type: 'nft_transfer', from: publicKey, collectionId, tokenId: Number(tokenId), to, fee: 1,
        ...(salePrice != null ? { salePrice } : {}),
        timestamp: Date.now(), nonce: generateNonce(),
    };
    return signAndSubmit('/v2/nft/transfer', payload, publicKey);
}

/** Creator only, reversible: a frozen collection accepts no mints (pause / resume minting). */
export async function nftFreezeCollection(publicKey: string, collectionId: string, frozen: boolean): Promise<ApiResult> {
    const payload: Payload = {
        type: 'nft_freeze_collection', from: publicKey, collectionId, frozen, fee: 0.1,
        timestamp: Date.now(), nonce: generateNonce(),
    };
    return signAndSubmit('/v2/nft/freeze-collection', payload, publicKey);
}

/**
 * Signed contract deployment through the extension (POST /v2/contract/publish,
 * GAME_READY). The node refuses the old unsigned /v2/contract/deploy (410 Gone).
 * The address derives from (from, nonce, wasm), so it's known before mining.
 */
export async function contractPublish(
    publicKey: string,
    wasmBase64: string,
    nonce: string,
): Promise<ApiResult & { address?: string }> {
    const chainId = await getChainId();
    const payload: Payload = {
        type: 'contract_deploy',
        from: publicKey,
        wasm: wasmBase64,
        ...(chainId ? { chainId } : {}),
        timestamp: Date.now(),
        nonce,
    };
    const r = await signAndSubmit('/v2/contract/publish', payload, publicKey);
    return { ...r, address: (r.data as { address?: string } | undefined)?.address };
}

/** Sign an off-chain auth payload (not submitted to the node), e.g. upload auth. */
export async function signAuthPayload(
    publicKey: string,
    payload: Record<string, unknown> & { from: string; timestamp: number; nonce: string },
): Promise<SignedTx> {
    return signPayload(payload, publicKey);
}
