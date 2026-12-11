/**
 * 1200×630 share cards as SVG, rasterised to PNG by resvg in the og-image
 * function. Text is laid out by hand (resvg has no text wrapping), using
 * rough Inter glyph widths to wrap and shrink long titles.
 */
import { LOGO_DATA_URI } from './logo';
import { PAGES, formatDuration, type ArtistMeta, type TrackMeta } from './shared';

const W = 1200;
const H = 630;

const esc = (s: string) =>
    s
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

/** Approximate advance width of a string in Inter Bold, in px. */
function measure(text: string, size: number): number {
    let em = 0;
    for (const ch of text) {
        if (ch === ' ') em += 0.26;
        else if ('iljtfrI.,:;\'!|()[]'.includes(ch)) em += 0.32;
        else if ('mwMW@'.includes(ch)) em += 0.86;
        else if (/[A-Z]/.test(ch)) em += 0.68;
        else if (/[0-9]/.test(ch)) em += 0.6;
        else if (/[a-z]/.test(ch)) em += 0.56;
        else if (ch.charCodeAt(0) > 0x2e80) em += 1.0; // CJK / emoji
        else em += 0.6;
    }
    return em * size;
}

function ellipsize(text: string, size: number, width: number): string {
    if (measure(text, size) <= width) return text;
    let t = text;
    while (t.length > 1 && measure(t + '…', size) > width) t = t.slice(0, -1);
    return t.trimEnd() + '…';
}

/** Greedy word wrap into at most `maxLines`; the last line is ellipsized. */
function wrap(text: string, size: number, width: number, maxLines: number): string[] {
    if (maxLines <= 1) return [ellipsize(text.trim(), size, width)];
    const words = text.split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let cur = '';
    for (let i = 0; i < words.length; i++) {
        const next = cur ? `${cur} ${words[i]}` : words[i];
        if (measure(next, size) <= width || !cur) {
            cur = next;
            continue;
        }
        lines.push(cur);
        cur = words[i];
        if (lines.length === maxLines - 1) {
            cur = words.slice(i).join(' ');
            break;
        }
    }
    if (cur) lines.push(cur);
    return lines.slice(0, maxLines).map((l) => ellipsize(l, size, width));
}

/** Biggest font size (stepping down) at which `text` fits in `maxLines`. */
function fit(text: string, width: number, maxLines: number, max: number, min: number) {
    for (let size = max; size >= min; size -= 4) {
        const words = text.split(/\s+/);
        const lines = wrap(text, size, width, maxLines);
        const fits = !lines.some((l) => l.endsWith('…')) && words.every((w) => measure(w, size) <= width);
        if (fits) return { size, lines };
    }
    return { size: min, lines: wrap(text, min, width, maxLines) };
}

function hue(seed: string): number {
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
    return h % 360;
}

const DEFS = `
  <linearGradient id="brand" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#ff3d5a"/>
    <stop offset="0.5" stop-color="#e0218a"/>
    <stop offset="1" stop-color="#8b3dff"/>
  </linearGradient>
  <linearGradient id="brandV" x1="0" y1="1" x2="0" y2="0">
    <stop offset="0" stop-color="#ff3d5a"/>
    <stop offset="0.55" stop-color="#e0218a"/>
    <stop offset="1" stop-color="#8b3dff"/>
  </linearGradient>
  <radialGradient id="glowA" cx="0.5" cy="0.5" r="0.5">
    <stop offset="0" stop-color="#ff2d6f" stop-opacity="0.55"/>
    <stop offset="1" stop-color="#ff2d6f" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="glowB" cx="0.5" cy="0.5" r="0.5">
    <stop offset="0" stop-color="#7c3aed" stop-opacity="0.5"/>
    <stop offset="1" stop-color="#7c3aed" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="fadeL" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#0a0a0a" stop-opacity="0.35"/>
    <stop offset="0.42" stop-color="#0a0a0a" stop-opacity="0.78"/>
    <stop offset="1" stop-color="#0a0a0a" stop-opacity="0.9"/>
  </linearGradient>
  <clipPath id="logoClip"><circle cx="0" cy="0" r="1"/></clipPath>
  <filter id="blur" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="38"/></filter>
  <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
    <feDropShadow dx="0" dy="18" stdDeviation="22" flood-color="#000" flood-opacity="0.65"/>
  </filter>
  <filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6"/></filter>`;

/** Dark base with rouge/violet glows and a faint grid. */
function backdrop(): string {
    let grid = '';
    for (let x = 0; x <= W; x += 60) grid += `<line x1="${x}" y1="0" x2="${x}" y2="${H}"/>`;
    for (let y = 0; y <= H; y += 60) grid += `<line x1="0" y1="${y}" x2="${W}" y2="${y}"/>`;
    return `
  <rect width="${W}" height="${H}" fill="#0a0a0a"/>
  <g stroke="#ffffff" stroke-opacity="0.035" stroke-width="1">${grid}</g>
  <circle cx="1060" cy="90" r="420" fill="url(#glowA)"/>
  <circle cx="160" cy="640" r="460" fill="url(#glowB)"/>`;
}

/** A cover image blown up and blurred behind everything. */
function coverBackdrop(cover: string): string {
    return `
  <rect width="${W}" height="${H}" fill="#0a0a0a"/>
  <image href="${cover}" x="-120" y="-280" width="${W + 240}" height="${W + 240}" preserveAspectRatio="xMidYMid slice" filter="url(#blur)" opacity="0.9"/>
  <rect width="${W}" height="${H}" fill="url(#fadeL)"/>
  <circle cx="1100" cy="40" r="360" fill="url(#glowA)" opacity="0.6"/>`;
}

/** Equaliser bars — the music motif. Deterministic per seed. */
function waveform(x: number, baseY: number, width: number, maxH: number, seed: string, bars = 48): string {
    let s = hue(seed) + 7;
    const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
    const gap = width / bars;
    const bw = Math.max(3, gap * 0.55);
    let out = '';
    for (let i = 0; i < bars; i++) {
        const env = Math.sin((Math.PI * (i + 0.5)) / bars); // taller in the middle
        const h = Math.max(6, maxH * (0.25 + 0.75 * rnd()) * (0.35 + 0.65 * env));
        out += `<rect x="${(x + i * gap).toFixed(1)}" y="${(baseY - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="${(bw / 2).toFixed(1)}"/>`;
    }
    return `<g fill="url(#brandV)">${out}</g>`;
}

/** Circular-clipped image without relying on CSS: a clipPath in user space. */
function circleImage(id: string, href: string, cx: number, cy: number, r: number): string {
    return `
  <clipPath id="${id}"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath>
  <image href="${href}" x="${cx - r}" y="${cy - r}" width="${r * 2}" height="${r * 2}" clip-path="url(#${id})" preserveAspectRatio="xMidYMid slice"/>`;
}

function brand(x: number, y: number, withDomain = true): string {
    return `
  <circle cx="${x}" cy="${y}" r="34" fill="#ff2d6f" opacity="0.4" filter="url(#soft)"/>
  ${circleImage('lg', LOGO_DATA_URI, x, y, 26)}
  <text x="${x + 42}" y="${y + 11}" font-family="Inter" font-weight="800" font-size="32" fill="#ffffff">qRougee</text>
  ${withDomain ? `<text x="${x + 42 + 150}" y="${y + 10}" font-family="Inter" font-weight="500" font-size="24" fill="#8a8a8a">music.rougee.app</text>` : ''}`;
}
function kickerText(x: number, y: number, label: string): string {
    const t = esc(label.toUpperCase());
    return `<text x="${x}" y="${y}" font-family="Inter" font-weight="800" font-size="24" letter-spacing="4" fill="url(#brand)">${t}</text>`;
}

const chipWidth = (label: string) => measure(label, 22) + 40;

const svg = (body: string) =>
    `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><defs>${DEFS}</defs>${body}</svg>`;

/** The site-wide card (home, and the fallback for anything unknown). */
export function siteCard(): string {
    const chips = ['Stream', 'Collect', 'Trade', 'Earn royalties'];
    let cx = 80;
    let chipsSvg = '';
    for (const c of chips) {
        const w = chipWidth(c);
        chipsSvg += `<rect x="${cx}" y="430" width="${w}" height="48" rx="24" fill="#ffffff" fill-opacity="0.06" stroke="#ffffff" stroke-opacity="0.14"/>
      <text x="${cx + w / 2}" y="462" text-anchor="middle" font-family="Inter" font-weight="700" font-size="22" fill="#e5e5e5">${esc(c)}</text>`;
        cx += w + 14;
    }
    return svg(`
  ${backdrop()}
  ${brand(106, 96)}
  ${kickerText(80, 218, 'Decentralized music')}
  <text x="76" y="318" font-family="Inter" font-weight="800" font-size="96" fill="#ffffff" letter-spacing="-2">Own your <tspan fill="url(#brand)">sound.</tspan></text>
  <text x="80" y="384" font-family="Inter" font-weight="500" font-size="32" fill="#a3a3a3">Stream, collect and trade music NFTs on RougeChain.</text>
  ${chipsSvg}
  ${waveform(80, 600, 1040, 70, 'qrougee', 64)}
  ${waveform(900, 236, 220, 150, 'site-eq', 11)}`);
}

/** A card for one of the app's static pages. */
export function pageCard(slug: string): string {
    const p = PAGES[slug];
    if (!p || slug === 'home') return siteCard();
    // One line if it fits at a big size, else two.
    const one = fit(p.headline, 1040, 1, 96, 76);
    const head = one.lines[0].endsWith('…') ? fit(p.headline, 1040, 2, 96, 60) : one;
    const lineH = head.size * 1.08;
    const top = 312;
    const headSvg = head.lines
        .map(
            (l, i) =>
                `<text x="76" y="${(top + i * lineH).toFixed(0)}" font-family="Inter" font-weight="800" font-size="${head.size}" fill="#ffffff" letter-spacing="-2">${esc(l)}</text>`,
        )
        .join('');
    const subY = top + (head.lines.length - 1) * lineH + 70;
    return svg(`
  ${backdrop()}
  ${brand(106, 96)}
  ${kickerText(80, 218, p.kicker)}
  ${headSvg}
  <text x="80" y="${subY.toFixed(0)}" font-family="Inter" font-weight="500" font-size="32" fill="#a3a3a3">${esc(ellipsize(p.sub, 32, 1040))}</text>
  ${waveform(900, 236, 220, 150, slug, 11)}
  ${waveform(80, 600, 1040, 56, slug + '-low', 64)}`);
}

function hslHex(h: number, sat: number, l: number): string {
    const s1 = sat / 100;
    const l1 = l / 100;
    const k = (n: number) => (n + h / 30) % 12;
    const a = s1 * Math.min(l1, 1 - l1);
    const f = (n: number) => l1 - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return '#' + [f(0), f(8), f(4)].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
}

const initialsOf = (title: string) =>
    [...title.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0] ?? '').join('')].join('').toUpperCase() || '♪';

/** Placeholder art for a track with no usable cover, drawn in a square at x,y. */
function placeholderArt(title: string, seed: string, x: number, y: number, size: number, clip: string): string {
    const h1 = hue(seed);
    return `<linearGradient id="ph" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${hslHex(h1, 62, 45)}"/><stop offset="1" stop-color="${hslHex((h1 + 42) % 360, 58, 20)}"/>
    </linearGradient>
    <g clip-path="url(#${clip})">
      <rect x="${x}" y="${y}" width="${size}" height="${size}" fill="url(#ph)"/>
      <circle cx="${x + size * 0.32}" cy="${y + size * 0.27}" r="${size * 0.55}" fill="#ffffff" fill-opacity="0.08"/>
      <text x="${x + size / 2}" y="${y + size * 0.62}" text-anchor="middle" font-family="Inter" font-weight="800" font-size="${size * 0.34}" fill="#ffffff" fill-opacity="0.9">${esc(initialsOf(title))}</text>
    </g>`;
}

/** A song / NFT card: the cover art front and centre. `cover` is a data URI or null. */
export function trackCard(t: TrackMeta, cover: string | null): string {
    const X = 560;
    const TW = 570;
    const kicker = t.collectible ? 'Collectible' : 'Song · Music NFT';
    const one = fit(t.title, TW, 1, 76, 56);
    const title = one.lines[0].endsWith('…') ? fit(t.title, TW, 2, 64, 40) : one;
    const lineH = title.size * 1.1;
    // The collection is usually named after the track — skip it when it repeats the title.
    const col = t.collection && !t.collection.toLowerCase().includes(t.title.toLowerCase()) ? t.collection : null;
    const meta = [t.genre, formatDuration(t.duration), t.collectible ? t.edition : col].filter(Boolean).join('  ·  ');
    const titleTop = 232;
    const titleSvg = title.lines
        .map(
            (l, i) =>
                `<text x="${X}" y="${(titleTop + i * lineH).toFixed(0)}" font-family="Inter" font-weight="800" font-size="${title.size}" fill="#ffffff" letter-spacing="-1">${esc(l)}</text>`,
        )
        .join('');
    const artistY = titleTop + (title.lines.length - 1) * lineH + 60;
    const metaY = artistY + 46;
    const ctaY = Math.max(450, (meta ? metaY : artistY) + 62);
    const S = 440;
    const cx = 70;
    const cy = 95;
    const art = cover
        ? `<image href="${cover}" x="${cx}" y="${cy}" width="${S}" height="${S}" preserveAspectRatio="xMidYMid slice" clip-path="url(#cv)"/>`
        : placeholderArt(t.title, t.id, cx, cy, S, 'cv');
    return svg(`
  ${cover ? coverBackdrop(cover) : backdrop()}
  <clipPath id="cv"><rect x="${cx}" y="${cy}" width="${S}" height="${S}" rx="26"/></clipPath>
  <rect x="${cx}" y="${cy}" width="${S}" height="${S}" rx="26" fill="#111" filter="url(#shadow)"/>
  ${art}
  <rect x="${cx}" y="${cy}" width="${S}" height="${S}" rx="26" fill="none" stroke="#ffffff" stroke-opacity="0.14" stroke-width="2"/>
  ${kickerText(X, 140, kicker)}
  ${titleSvg}
  <text x="${X}" y="${artistY.toFixed(0)}" font-family="Inter" font-weight="700" font-size="36" fill="#f0f0f0">${esc(ellipsize(t.artist, 36, TW))}</text>
  ${meta ? `<text x="${X}" y="${metaY.toFixed(0)}" font-family="Inter" font-weight="500" font-size="26" fill="#a3a3a3">${esc(ellipsize(meta, 26, TW))}</text>` : ''}
  <circle cx="${X + 34}" cy="${ctaY.toFixed(0)}" r="34" fill="url(#brand)"/>
  <path d="M ${X + 26} ${(ctaY - 18).toFixed(0)} L ${X + 52} ${ctaY.toFixed(0)} L ${X + 26} ${(ctaY + 18).toFixed(0)} Z" fill="#ffffff"/>
  <text x="${X + 86}" y="${(ctaY + 10).toFixed(0)}" font-family="Inter" font-weight="700" font-size="28" fill="#ffffff">${t.collectible ? 'View on qRougee' : 'Listen on qRougee'}</text>
  ${waveform(X, 590, 560, 36, t.id, 40)}`);
}

/** An artist card: up to three covers fanned out, name, track count. */
export function artistCard(a: ArtistMeta, covers: string[]): string {
    const X = 600;
    const TW = 540;
    const oneLine = fit(a.name, TW, 1, 88, 64);
    const name = oneLine.lines[0].endsWith('…') ? fit(a.name, TW, 2, 76, 48) : oneLine;
    const lineH = name.size * 1.06;
    const nameSvg = name.lines
        .map(
            (l, i) =>
                `<text x="${X}" y="${(270 + i * lineH).toFixed(0)}" font-family="Inter" font-weight="800" font-size="${name.size}" fill="#ffffff" letter-spacing="-1">${esc(l)}</text>`,
        )
        .join('');
    const after = 270 + (name.lines.length - 1) * lineH;
    const S = 330;
    const spots = [
        { x: 70, y: 170, r: -8 },
        { x: 230, y: 130, r: 6 },
        { x: 150, y: 150, r: -1 },
    ];
    const art = covers
        .slice(0, 3)
        .map((c, i) => {
            const p = spots[covers.length === 1 ? 2 : i];
            const cxm = p.x + S / 2;
            const cym = p.y + S / 2;
            return `<g transform="rotate(${p.r} ${cxm} ${cym})">
        <clipPath id="ac${i}"><rect x="${p.x}" y="${p.y}" width="${S}" height="${S}" rx="22"/></clipPath>
        <rect x="${p.x}" y="${p.y}" width="${S}" height="${S}" rx="22" fill="#111" filter="url(#shadow)"/>
        <image href="${c}" x="${p.x}" y="${p.y}" width="${S}" height="${S}" preserveAspectRatio="xMidYMid slice" clip-path="url(#ac${i})"/>
        <rect x="${p.x}" y="${p.y}" width="${S}" height="${S}" rx="22" fill="none" stroke="#ffffff" stroke-opacity="0.16" stroke-width="2"/>
      </g>`;
        })
        .join('');
    const noArt = covers.length
        ? ''
        : `<clipPath id="ap"><rect x="150" y="150" width="${S}" height="${S}" rx="22"/></clipPath>
      <rect x="150" y="150" width="${S}" height="${S}" rx="22" fill="#111" filter="url(#shadow)"/>
      ${placeholderArt(a.name, a.name, 150, 150, S, 'ap')}`;
    const count = a.tracks === 1 ? '1 track' : `${a.tracks} tracks`;
    return svg(`
  ${covers[0] ? coverBackdrop(covers[0]) : backdrop()}
  ${art}${noArt}
  ${kickerText(X, 170, 'Artist')}
  ${nameSvg}
  <text x="${X}" y="${(after + 70).toFixed(0)}" font-family="Inter" font-weight="500" font-size="30" fill="#c4c4c4">${a.tracks ? `${count} on qRougee` : 'Music on qRougee'}</text>
  <circle cx="${X + 34}" cy="${(after + 160).toFixed(0)}" r="34" fill="url(#brand)"/>
  <path d="M ${X + 26} ${(after + 142).toFixed(0)} L ${X + 52} ${(after + 160).toFixed(0)} L ${X + 26} ${(after + 178).toFixed(0)} Z" fill="#ffffff"/>
  <text x="${X + 86}" y="${(after + 169).toFixed(0)}" font-family="Inter" font-weight="700" font-size="28" fill="#ffffff">Listen on qRougee</text>
  ${brand(X + 26, 570, false)}`);
}
