/**
 * Art lock for album-cover collectibles.
 *
 * Collectible collections are public-mint on chain, and today's node lets the
 * minter supply any metadata. So the chain alone would let anyone mint any art
 * (or a fake "track") into an artist's collectible collection. Until the node
 * gets a native locked-edition rule, the app enforces the lock:
 *
 *  - Collectors always mint the collection's own cover (`collectibleMintOpts`).
 *  - A token minted by anyone other than the collection's creator only counts
 *    if it is exactly that cover: same image, collectible type, no audio. Any
 *    other fan-minted token is dropped from every feed and page.
 *  - The creator can pause minting (nft_freeze_collection).
 *
 * `token.creator` is the minter (the node sets it from the tx signer).
 *
 * Where the node's LOCKED_EDITION upgrade is active, new collectibles are
 * native locked editions (lockedEdition.ts): the node itself copies the art
 * into every mint, so their tokens are always genuine and minting sends no art.
 */
import type { NftCollection, NftToken } from '@rougechain/sdk';

export const COLLECTIBLE_TYPE = 'album_cover_collectible';

function safeDecode(u: string): string {
    try { return decodeURI(u); } catch { return u; }
}

/** Compare URIs whether or not one side was percent-encoded. */
export function sameUri(a?: string | null, b?: string | null): boolean {
    if (!a || !b) return false;
    return safeDecode(a.trim()) === safeDecode(b.trim());
}

type ColLike = Pick<NftCollection, 'creator' | 'image'> & { public_mint?: boolean; locked_art?: boolean };
type TokenLike = Pick<NftToken, 'creator' | 'metadata_uri' | 'attributes'>;

/** True when a token is legitimate for its collection (see module comment). */
export function isGenuineToken(token: TokenLike, col: ColLike): boolean {
    if (col.locked_art) return true; // the node wrote the art itself
    if (!token.creator || token.creator === col.creator) return true;
    if (!col.public_mint) return false; // node wouldn't allow it; don't trust it either
    const attrs = (token.attributes ?? {}) as Record<string, unknown>;
    if (attrs.type !== COLLECTIBLE_TYPE) return false;
    if (attrs.audioUrl || attrs.animation_url || attrs.audio) return false;
    return sameUri(token.metadata_uri, col.image);
}

/** The only mint a collector should ever sign: the collection's own cover. */
export function collectibleMintOpts(
    col: { collection_id: string; image?: string | null; locked_art?: boolean },
    name: string,
    extra: Record<string, unknown> = {},
): { collectionId: string; name: string; metadataUri?: string; attributes?: Record<string, unknown> } {
    // Native locked edition: the node names the copy and writes the art itself.
    if (col.locked_art) return { collectionId: col.collection_id, name };
    if (!col.image) throw new Error("This collectible has no cover art on chain, so it can't be minted.");
    return {
        collectionId: col.collection_id,
        name,
        metadataUri: col.image,
        attributes: { type: COLLECTIBLE_TYPE, ...extra },
    };
}
