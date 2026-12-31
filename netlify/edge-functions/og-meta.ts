/**
 * Per-page link previews for music.rougee.app.
 *
 * The app is a client-rendered SPA, so every URL serves the same index.html,
 * and link-preview crawlers (iMessage, X, Discord, Telegram, WhatsApp, Slack…)
 * don't run JS. This rewrites the <head> so each link unfurls with its own
 * title, description and share image (drawn by the og-image function):
 *
 *   /track/:id    the song / NFT: cover art, title, artist
 *   /artist/:name the artist: their covers and track count
 *   /marketplace, /upload, …  a card per page
 *
 * Track and artist names come from RougeChain, looked up only for crawlers so
 * people opening the app never wait on it.
 */
import { fixArtistLink } from '../../src/utils/nameFixes.ts';
import {
    OG_VERSION,
    PAGES,
    SITE,
    fetchArtist,
    fetchTrack,
    formatDuration,
    pageForPath,
} from '../og/shared.ts';

const BOT =
    /bot|crawl|spider|slurp|facebookexternalhit|facebot|embedly|iframely|preview|whatsapp|telegram|discord|slack|skype|linkedin|pinterest|redditbot|mastodon|bluesky|vkshare|quora|tumblr|outbrain|nuzzel|bitly|google-pagerenderer|chatgpt|claude|perplexity/i;

const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

interface Meta {
    title: string;
    description: string;
    image: string;
    imageAlt: string;
    type: string;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

async function metaFor(path: string, origin: string, isBot: boolean): Promise<Meta> {
    const img = (p: string) => `${origin}/og/${p}.png?v=${OG_VERSION}`;
    const parts = path.split('/').filter(Boolean);

    if (parts[0] === 'track' && parts[1]) {
        const id = decodeURIComponent(parts[1]);
        const base: Meta = {
            title: `${SITE} — Listen`,
            description: PAGES.home.description,
            image: img(`track/${encodeURIComponent(id)}`),
            imageAlt: 'Song cover art',
            type: 'music.song',
        };
        if (!isBot) return base;
        const t = await fetchTrack(id, 2000);
        if (!t) return base;
        const what = t.collectible ? 'Collectible' : 'Music NFT';
        const facts = [t.genre, formatDuration(t.duration), t.collectible ? t.edition : null].filter(Boolean).join(' · ');
        return {
            ...base,
            title: `${t.title} — ${t.artist} · ${SITE}`,
            description: clip(
                `${t.collectible ? 'Collect' : 'Listen to'} “${t.title}” by ${t.artist} on ${SITE}` +
                    (t.description ? ` — ${t.description.replace(/[.\s]+$/, '')}. ` : '. ') +
                    (facts ? `${facts} · ${what} on RougeChain.` : `${what} on RougeChain.`),
                300,
            ),
            imageAlt: `${t.title} by ${t.artist}`,
            type: t.collectible ? 'website' : 'music.song',
        };
    }

    if (parts[0] === 'artist' && parts[1]) {
        const name = fixArtistLink(decodeURIComponent(parts[1]));
        const meta: Meta = {
            title: `${name} · ${SITE}`,
            description: `Listen to ${name} on ${SITE} — music NFTs on RougeChain. Artists earn royalties on every sale.`,
            image: img(`artist/${encodeURIComponent(name)}`),
            imageAlt: `${name} on ${SITE}`,
            type: 'profile',
        };
        if (!isBot) return meta;
        const a = await fetchArtist(name, 2500);
        if (a.tracks) {
            meta.description = `${name} has ${a.tracks === 1 ? '1 track' : `${a.tracks} tracks`} on ${SITE}. Stream and collect their music NFTs on RougeChain.`;
        }
        return meta;
    }

    const slug = pageForPath(path);
    const p = PAGES[slug];
    return {
        title: p.title,
        description: p.description,
        image: img(slug === 'home' ? 'site' : `page/${slug}`),
        imageAlt: `${p.headline} — ${SITE}`,
        type: 'website',
    };
}

interface EdgeContext {
    next: () => Promise<Response>;
    waitUntil?: (p: Promise<unknown>) => void;
}

export default async (request: Request, context: EdgeContext): Promise<Response> => {
    const res = await context.next();
    if (!(res.headers.get('content-type') || '').includes('text/html')) return res;

    const url = new URL(request.url);
    const isBot = BOT.test(request.headers.get('user-agent') || '');
    let meta: Meta;
    try {
        meta = await metaFor(url.pathname, url.origin, isBot);
    } catch {
        return res;
    }
    const pageUrl = `${url.origin}${url.pathname}`;
    // A crawler asks for the page first, then its image: start drawing the image
    // now so it's cached (or nearly) by the time the image request arrives.
    if (isBot && /^\/(track|artist)\//.test(url.pathname)) {
        context.waitUntil?.(fetch(meta.image).then((r) => r.arrayBuffer()).catch(() => null));
    }

    let html = await res.text();
    // Drop the static site-wide tags so ours are the only ones.
    html = html
        .replace(/\s*<meta[^>]+(?:property="og:[^"]*"|name="twitter:[^"]*"|name="description")[^>]*>/g, '')
        .replace(/<title>[^<]*<\/title>/, `<title>${esc(meta.title)}</title>`);

    const tags = `
    <meta name="description" content="${esc(meta.description)}" />
    <link rel="canonical" href="${esc(pageUrl)}" />
    <meta property="og:type" content="${meta.type}" />
    <meta property="og:site_name" content="${SITE}" />
    <meta property="og:title" content="${esc(meta.title)}" />
    <meta property="og:description" content="${esc(meta.description)}" />
    <meta property="og:url" content="${esc(pageUrl)}" />
    <meta property="og:image" content="${esc(meta.image)}" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="${esc(meta.imageAlt)}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${esc(meta.title)}" />
    <meta name="twitter:description" content="${esc(meta.description)}" />
    <meta name="twitter:image" content="${esc(meta.image)}" />
    <meta name="twitter:image:alt" content="${esc(meta.imageAlt)}" />
  `;
    html = html.replace('</head>', `${tags}</head>`);

    const headers = new Headers(res.headers);
    headers.delete('content-length');
    headers.delete('content-encoding');
    headers.delete('etag');
    if (isBot) headers.set('cache-control', 'public, max-age=300');
    return new Response(html, { status: res.status, headers });
};

export const config = {
    path: '/*',
    excludedPath: [
        '/og/*',
        '/assets/*',
        '/.netlify/*',
        '/*.png',
        '/*.jpg',
        '/*.svg',
        '/*.ico',
        '/*.js',
        '/*.css',
        '/*.json',
        '/*.txt',
        '/*.webmanifest',
        '/*.map',
    ],
};
