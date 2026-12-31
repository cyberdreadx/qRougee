/**
 * Share-card data shared by the edge function (which writes the og: tags) and
 * the image function (which draws the PNG). No Node- or Deno-only imports here.
 */
// The extension is needed: the edge function runs on Deno.
import { fixArtistLink, fixName } from '../../src/utils/nameFixes.ts';

export const SITE = 'qRougee';
export const SITE_URL = 'https://music.rougee.app';
export const API = 'https://api.rougechain.io/api';
/** Bump to make every chat app / social site fetch fresh images. */
export const OG_VERSION = '2';

export interface PageInfo {
    /** Small uppercase label above the headline on the card. */
    kicker: string;
    /** Big headline on the card. */
    headline: string;
    /** Line under the headline on the card. */
    sub: string;
    /** <title> / og:title. */
    title: string;
    /** og:description. */
    description: string;
}

const DEFAULT_DESC =
    'Stream, collect and trade music NFTs on RougeChain. Artists earn royalties on every sale.';

export const PAGES: Record<string, PageInfo> = {
    home: {
        kicker: 'Decentralized music',
        headline: 'Own your sound.',
        sub: 'Stream, collect and trade music NFTs on RougeChain.',
        title: 'qRougee — Own your sound',
        description: DEFAULT_DESC,
    },
    search: {
        kicker: 'Search',
        headline: 'Find your next track.',
        sub: 'Songs, artists and collections on qRougee.',
        title: 'Search · qRougee',
        description: 'Search songs, artists and music NFT collections on qRougee.',
    },
    library: {
        kicker: 'Your library',
        headline: 'Your music, your keys.',
        sub: 'The tracks you own and love, kept on-chain.',
        title: 'Your Library · qRougee',
        description: 'Your liked tracks and owned music NFTs on qRougee.',
    },
    playlists: {
        kicker: 'Playlists',
        headline: 'Build the vibe.',
        sub: 'Make playlists from music you collect.',
        title: 'Playlists · qRougee',
        description: 'Create playlists from music NFTs on qRougee.',
    },
    upload: {
        kicker: 'For artists',
        headline: 'Mint your track.',
        sub: 'Set your royalty splits. Get paid on every sale.',
        title: 'Mint a Track · qRougee',
        description:
            'Upload your music, mint it as an NFT on RougeChain, set royalty splits and launch a song token.',
    },
    trade: {
        kicker: 'Song tokens',
        headline: 'Trade song tokens.',
        sub: 'Back the tracks you believe in.',
        title: 'Trade Song Tokens · qRougee',
        description: 'Buy and sell song tokens on RougeChain with qRougee.',
    },
    marketplace: {
        kicker: 'Marketplace',
        headline: 'Collect the music.',
        sub: 'Buy and sell music NFTs. Every sale pays the artist.',
        title: 'Marketplace · qRougee',
        description: 'Buy and sell music NFTs on qRougee. Artists earn a royalty on every resale.',
    },
    collectibles: {
        kicker: 'Collectibles',
        headline: 'Limited editions.',
        sub: 'Album-cover collectibles, locked on-chain.',
        title: 'Collectibles · qRougee',
        description: 'Limited-edition album-cover collectibles from qRougee artists, on RougeChain.',
    },
    royalties: {
        kicker: 'Royalties',
        headline: 'Get paid for your art.',
        sub: 'Royalties split automatically on-chain.',
        title: 'Royalties · qRougee',
        description: 'Track your music earnings and royalty splits on qRougee.',
    },
    wallet: {
        kicker: 'Wallet',
        headline: 'Your keys. Your music.',
        sub: 'A post-quantum wallet for RougeChain.',
        title: 'Wallet · qRougee',
        description: 'Your RougeChain wallet on qRougee.',
    },
    explorer: {
        kicker: 'Explorer',
        headline: 'Every mint, on the record.',
        sub: 'Browse tracks, mints and sales on RougeChain.',
        title: 'Explorer · qRougee',
        description: 'Explore every music NFT, mint and sale on RougeChain.',
    },
};

/** Which static page a URL path belongs to (unknown paths → home). */
export function pageForPath(path: string): string {
    const first = path.split('/').filter(Boolean)[0] ?? '';
    return first in PAGES ? first : 'home';
}

export interface TrackMeta {
    id: string;
    title: string;
    artist: string;
    collection: string;
    coverUrl: string | null;
    genre: string | null;
    duration: number;
    /** Album-cover collectible rather than a song. */
    collectible: boolean;
    edition: string | null;
    description: string | null;
}

export interface ArtistMeta {
    name: string;
    tracks: number;
    covers: string[];
}

/** "col:abc:SYM_7" → collection "col:abc:SYM", token 7. */
export function parseTrackId(id: string): { collectionId: string; tokenId: string } | null {
    const i = id.lastIndexOf('_');
    if (i <= 0) return null;
    const tokenId = id.slice(i + 1);
    if (!/^\d+$/.test(tokenId)) return null;
    return { collectionId: id.slice(0, i), tokenId };
}

async function getJson<T>(path: string, ms: number): Promise<T | null> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms);
    try {
        const r = await fetch(API + path, { signal: ctl.signal });
        return r.ok ? ((await r.json()) as T) : null;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

interface Token {
    token_id: number;
    name?: string;
    creator?: string;
    attributes?: Record<string, unknown> | null;
}
interface Collection {
    collection_id: string;
    name?: string;
    image?: string | null;
    max_supply?: number | null;
    minted?: number;
}

const str = (v: unknown): string | null =>
    typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null;

/** Old mints stored IPFS URLs with raw spaces; encodeURI is idempotent on safe ones. */
const fixUrl = (u: string | null): string | null => (u && /^https?:/i.test(u) ? encodeURI(u) : null);

const shortKey = (k: string) => (k.length > 16 ? `${k.slice(0, 8)}…${k.slice(-6)}` : k);

function toTrack(id: string, t: Token, c: Collection | null): TrackMeta {
    const a = t.attributes ?? {};
    const col = parseTrackId(id)?.collectionId ?? '';
    return {
        id,
        title: str(t.name) ?? 'Untitled',
        artist: fixName(col, str(a.artist) ?? shortKey(t.creator ?? '')),
        collection: fixName(col, str(c?.name) ?? ''),
        coverUrl: fixUrl(str(a.coverUrl)) ?? fixUrl(str(c?.image)),
        genre: str(a.genre) && a.genre !== 'Unknown' ? str(a.genre) : null,
        duration: parseInt(String(a.duration ?? '0'), 10) || 0,
        collectible: a.type === 'album_cover_collectible',
        edition: c?.max_supply ? `#${t.token_id} of ${c.max_supply}` : null,
        description: str(a.description),
    };
}

/** A track / NFT by its app id, or null if it isn't on chain. */
export async function fetchTrack(id: string, ms = 2500): Promise<TrackMeta | null> {
    const p = parseTrackId(id);
    if (!p) return null;
    const enc = encodeURIComponent(p.collectionId);
    const [tok, col] = await Promise.all([
        getJson<Token & { token?: Token }>(`/nft/token/${enc}/${p.tokenId}`, ms),
        getJson<Collection & { collection?: Collection }>(`/nft/collection/${enc}`, ms),
    ]);
    const t = tok?.token ?? (tok && 'token_id' in tok ? tok : null);
    if (!t) return null;
    const c = col?.collection ?? (col && 'collection_id' in col ? col : null);
    return toTrack(id, t, c);
}

/** An artist (by display name, as in /artist/:name): track count + a few covers. */
export async function fetchArtist(name: string, ms = 3000): Promise<ArtistMeta> {
    name = fixArtistLink(name);
    const out: ArtistMeta = { name, tracks: 0, covers: [] };
    const cols = await getJson<{ collections?: Collection[] }>('/nft/collections', ms);
    const list = (cols?.collections ?? []).filter((c) => (c.minted ?? 1) > 0).slice(0, 40);
    const lists = await Promise.all(
        list.map((c) =>
            getJson<{ tokens?: Token[] }>(
                `/nft/collection/${encodeURIComponent(c.collection_id)}/tokens?limit=50`,
                ms,
            ).then((r) => ({ c, tokens: r?.tokens ?? [] })),
        ),
    );
    const want = name.toLowerCase();
    for (const { c, tokens } of lists) {
        for (const t of tokens) {
            const tr = toTrack(`${c.collection_id}_${t.token_id}`, t, c);
            if (tr.artist.toLowerCase() !== want || tr.collectible) continue;
            out.tracks += 1;
            if (tr.coverUrl && !out.covers.includes(tr.coverUrl) && out.covers.length < 3) out.covers.push(tr.coverUrl);
        }
    }
    return out;
}

export function formatDuration(s: number): string {
    if (!s) return '';
    return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}
