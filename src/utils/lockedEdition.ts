/**
 * Native locked editions (node LOCKED_EDITION upgrade, SDK >= 1.17).
 *
 * A collection created with `lockedArt: true` makes the node itself copy the
 * collection's on-chain image into every mint, whoever mints and whatever art
 * they send. That is the real art lock; the app-side filter in artLock.ts stays
 * as the fallback for networks where the upgrade isn't active yet (mainnet at
 * the time of writing; testnet from block 1700).
 *
 * The node requires the image inline as a data:image/… URI of at most 32 KiB
 * and a max supply.
 */
import type { RougeChain } from '@rougechain/sdk';

/** The node's cap on a locked edition's inline image (bytes of the data URI). */
export const LOCKED_IMAGE_MAX_BYTES = 32 * 1024;
/** Edition size used when the creator picked "unlimited" (the node needs a cap). */
export const LOCKED_DEFAULT_MAX_SUPPLY = 1_000_000;

const activeCache = new Map<RougeChain, Promise<boolean>>();

/** True when the connected node enforces LOCKED_EDITION for the next block. */
export function lockedEditionActive(rc: RougeChain): Promise<boolean> {
    let p = activeCache.get(rc);
    if (!p) {
        p = rc.getStats()
            .then((s) => {
                const h = s.upgrade_schedule?.locked_edition;
                return typeof h === 'number' && Number(s.height) + 1 >= h;
            })
            .catch(() => false);
        activeCache.set(rc, p);
    }
    return p;
}

function blobToDataUri(file: Blob): Promise<string> {
    return new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result));
        r.onerror = () => rej(r.error);
        r.readAsDataURL(file);
    });
}

const utf8Len = (s: string) => new TextEncoder().encode(s).length;

/**
 * Shrink cover art to an inline WebP/JPEG data URI under the node's cap
 * (ported from LATTICE's media.ts). Small images go on chain untouched; larger
 * ones step down size and quality until they fit.
 */
export async function coverToLockedImage(file: Blob, maxBytes = LOCKED_IMAGE_MAX_BYTES): Promise<string> {
    if (/^image\/(gif|png|webp|jpeg)$/.test(file.type) && file.size * 1.37 + 40 < maxBytes) {
        const uri = await blobToDataUri(file);
        if (utf8Len(uri) <= maxBytes) return uri;
    }
    const bmp = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error("This browser can't resize images for the on-chain edition.");
    const webp = canvas.toDataURL('image/webp').startsWith('data:image/webp');
    for (const dim of [640, 512, 400, 320, 256, 200]) {
        const scale = Math.min(1, dim / Math.max(bmp.width, bmp.height));
        canvas.width = Math.max(1, Math.round(bmp.width * scale));
        canvas.height = Math.max(1, Math.round(bmp.height * scale));
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
        for (const q of [0.85, 0.72, 0.6, 0.48, 0.36]) {
            const uri = canvas.toDataURL(webp ? 'image/webp' : 'image/jpeg', q);
            if (utf8Len(uri) <= maxBytes) return uri;
        }
    }
    throw new Error("Couldn't shrink the cover under the 32 KB on-chain limit.");
}
