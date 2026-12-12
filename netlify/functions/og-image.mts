/**
 * Share images for music.rougee.app (1200×630 PNG).
 *
 *   /og/site.png                 the site card
 *   /og/page/<page>.png          a card per app page (marketplace, upload, …)
 *   /og/track/<trackId>.png      a song / NFT: its cover art, title, artist
 *   /og/artist/<name>.png        an artist: their covers, name, track count
 *
 * The og-meta edge function points og:image at these. Cards are SVG
 * (netlify/og/card.ts) rasterised with resvg (WASM). Netlify's CDN keeps each
 * image for a day, so the chain is only asked once per card.
 */
import { Resvg, initWasm } from '@resvg/resvg-wasm';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { artistCard, pageCard, siteCard, trackCard } from '../og/card';
import { PAGES, fetchArtist, fetchTrack } from '../og/shared';

const RESVG_VERSION = '2.6.2';
const FONT_FILES = ['Inter-Medium.ttf', 'Inter-Bold.ttf', 'Inter-ExtraBold.ttf'];
// Same Inter files from Google Fonts, used if the bundled copies can't be read.
const FONT_URLS = [
    'https://fonts.gstatic.com/s/inter/v21/UcCO3FwrK3iLTeHuS_nVMrMxCp50SjIw2boKoduKmMEVuI6fMZg.ttf',
    'https://fonts.gstatic.com/s/inter/v21/UcCO3FwrK3iLTeHuS_nVMrMxCp50SjIw2boKoduKmMEVuFuYMZg.ttf',
    'https://fonts.gstatic.com/s/inter/v21/UcCO3FwrK3iLTeHuS_nVMrMxCp50SjIw2boKoduKmMEVuDyYMZg.ttf',
];

/** First readable copy of a bundled file (paths differ between local and deployed). */
async function readBundled(rel: string[]): Promise<Buffer | null> {
    const roots = [process.cwd(), join(process.cwd(), '..'), '/var/task'];
    for (const root of roots) {
        try {
            return await readFile(join(root, ...rel));
        } catch {
            /* try the next */
        }
    }
    return null;
}

async function fetchBytes(url: string): Promise<Uint8Array> {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url} → ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
}

let ready: Promise<Uint8Array[]> | null = null;
/** Init resvg once per instance and load the fonts. */
function setup(): Promise<Uint8Array[]> {
    ready ??= (async () => {
        const wasm =
            (await readBundled(['node_modules', '@resvg', 'resvg-wasm', 'index_bg.wasm'])) ??
            (await fetchBytes(`https://cdn.jsdelivr.net/npm/@resvg/resvg-wasm@${RESVG_VERSION}/index_bg.wasm`));
        await initWasm(wasm);
        return Promise.all(
            FONT_FILES.map(
                async (f, i) => (await readBundled(['netlify', 'og', 'fonts', f])) ?? fetchBytes(FONT_URLS[i]),
            ),
        );
    })().catch((e) => {
        ready = null; // retry on the next request
        throw e;
    });
    return ready;
}

/** Image bytes → data URI, only for formats resvg can draw. */
function toDataUri(buf: Uint8Array): string | null {
    const b = buf;
    let mime: string | null = null;
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) mime = 'image/png';
    else if (b[0] === 0xff && b[1] === 0xd8) mime = 'image/jpeg';
    else if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) mime = 'image/gif';
    else if (String.fromCharCode(...b.slice(8, 12)) === 'WEBP') mime = 'image/webp';
    return mime ? `data:${mime};base64,${Buffer.from(b).toString('base64')}` : null;
}

const MAX_IMAGE = 8_000_000;

/** Fetch a cover image as a data URI, or null (timeout, too big, unknown format). */
async function coverData(url: string | null, ms = 5000): Promise<string | null> {
    if (!url) return null;
    if (url.startsWith('data:')) return url;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms);
    try {
        const r = await fetch(url, { signal: ctl.signal });
        if (!r.ok) return null;
        if (Number(r.headers.get('content-length') || 0) > MAX_IMAGE) return null;
        const buf = new Uint8Array(await r.arrayBuffer());
        return buf.byteLength && buf.byteLength <= MAX_IMAGE ? toDataUri(buf) : null;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

const pngUri = (png: Uint8Array) => `data:image/png;base64,${Buffer.from(png).toString('base64')}`;

/**
 * Decode a (often multi-MB) cover once and shrink it to `size` px, plus a tiny
 * blurred copy for the card background — blurring at full size is what's slow.
 */
async function prepCover(uri: string | null, size: number): Promise<{ art: string; bg: string } | null> {
    if (!uri) return null;
    try {
        await setup();
        const art = new Resvg(
            `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><image href="${uri}" width="${size}" height="${size}" preserveAspectRatio="xMidYMid slice"/></svg>`,
        ).render().asPng();
        const artUri = pngUri(art);
        const bg = new Resvg(
            `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><defs><filter id="b" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="5"/></filter></defs><image href="${artUri}" x="-8" y="-8" width="112" height="112" filter="url(#b)"/></svg>`,
        ).render().asPng();
        return { art: artUri, bg: pngUri(bg) };
    } catch {
        return null; // undecodable image → placeholder art
    }
}

/** Build the SVG for a request path (without the /og prefix handling). */
export async function svgFor(path: string): Promise<{ svg: string; found: boolean }> {
    const m = path.match(/^\/og\/(site|page|track|artist)(?:\/(.+?))?\.png$/);
    if (!m) return { svg: siteCard(), found: false };
    const [, kind, rawArg] = m;
    const arg = rawArg ? decodeURIComponent(rawArg) : '';
    if (kind === 'page') return { svg: pageCard(arg), found: arg in PAGES };
    if (kind === 'track') {
        const t = await fetchTrack(arg);
        if (!t) return { svg: siteCard(), found: false };
        const c = await prepCover(await coverData(t.coverUrl), 440);
        return { svg: trackCard(t, c?.art ?? null, c?.bg ?? null), found: true };
    }
    if (kind === 'artist') {
        const a = await fetchArtist(arg);
        const prepped = (
            await Promise.all(a.covers.map(async (c) => prepCover(await coverData(c), 330)))
        ).filter((c): c is { art: string; bg: string } => !!c);
        return {
            svg: artistCard(a, prepped.map((c) => c.art), prepped[0]?.bg ?? null),
            found: a.tracks > 0,
        };
    }
    return { svg: siteCard(), found: true };
}

// Scripts Inter doesn't cover → the Noto family that does. Google Fonts serves
// a font cut down to just the characters asked for (`text=`), so it's tiny.
const SCRIPTS: [RegExp, string][] = [
    [/[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/u, 'Noto Sans JP'],
    [/[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/u, 'Noto Sans KR'],
    [/[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff]/u, 'Noto Sans Arabic'],
    [/[\u0590-\u05ff]/u, 'Noto Sans Hebrew'],
    [/[\u0e00-\u0e7f]/u, 'Noto Sans Thai'],
    [/[\u0900-\u097f]/u, 'Noto Sans Devanagari'],
    [/[\u2190-\u21ff\u2600-\u27bf\u{1f000}-\u{1faff}]/u, 'Noto Emoji'],
];

const fallbackCache = new Map<string, Uint8Array | null>();

/** A Noto font holding just `chars`, or null. */
async function notoSubset(family: string, chars: string): Promise<Uint8Array | null> {
    const key = `${family}|${chars}`;
    if (fallbackCache.has(key)) return fallbackCache.get(key)!;
    let out: Uint8Array | null = null;
    try {
        const css = await fetch(
            `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family)}:wght@700&text=${encodeURIComponent(chars)}`,
            { headers: { 'user-agent': 'Mozilla/4.0' }, signal: AbortSignal.timeout(3000) }, // old UA → TTF
        ).then((r) => (r.ok ? r.text() : ''));
        const url = css.match(/url\((https:[^)]+)\)/)?.[1];
        if (url) out = await fetchBytes(url);
    } catch {
        out = null;
    }
    if (fallbackCache.size > 200) fallbackCache.clear();
    fallbackCache.set(key, out);
    return out;
}

/** Fonts for any non-Latin text in the card (titles and names can be anything). */
async function fallbackFonts(svg: string): Promise<{ families: string[]; buffers: Uint8Array[] }> {
    const text = [...svg.matchAll(/>([^<]+)</g)].map((m) => m[1]).join('');
    const families: string[] = [];
    const buffers: Uint8Array[] = [];
    await Promise.all(
        SCRIPTS.map(async ([re, family]) => {
            const chars = [...new Set([...text].filter((c) => re.test(c)))].join('');
            if (!chars) return;
            const buf = await notoSubset(family, chars);
            if (buf) {
                families.push(family);
                buffers.push(buf);
            }
        }),
    );
    return { families, buffers };
}

export async function renderPng(svg: string): Promise<Uint8Array> {
    const [fonts, extra] = await Promise.all([setup(), fallbackFonts(svg)]);
    // Name the fallbacks after Inter so each glyph comes from whichever font has it.
    const doc = extra.families.length
        ? svg.replaceAll('font-family="Inter"', `font-family="Inter, ${extra.families.join(', ')}"`)
        : svg;
    const r = new Resvg(doc, {
        fitTo: { mode: 'width', value: 1200 },
        font: { fontBuffers: [...fonts, ...extra.buffers], defaultFontFamily: 'Inter', loadSystemFonts: false },
    });
    return r.render().asPng();
}

export default async (req: Request): Promise<Response> => {
    const { pathname } = new URL(req.url);
    try {
        const { svg, found } = await svgFor(pathname);
        const png = await renderPng(svg);
        return new Response(Buffer.from(png), {
            headers: {
                'content-type': 'image/png',
                'cache-control': 'public, max-age=3600',
                // Keep good cards a day at the edge; retry misses (chain hiccups) sooner.
                'netlify-cdn-cache-control': found
                    ? 'public, durable, s-maxage=86400, stale-while-revalidate=604800'
                    : 'public, durable, s-maxage=300',
                'access-control-allow-origin': '*',
            },
        });
    } catch (e) {
        return new Response(`render error: ${e instanceof Error ? e.message : String(e)}`, {
            status: 500,
            headers: { 'cache-control': 'no-store' },
        });
    }
};

export const config = { path: '/og/*' };
