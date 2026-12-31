/**
 * Over-the-air updates: once a change to the website is live, installed apps
 * pick it up without a new build. Changes to native code still need one (see
 * scripts/app-update.mjs for how that's told apart).
 *
 * An update downloads quietly and is switched to only when it can't interrupt:
 * at the next cold start, or on coming back after a while away. If the new
 * version doesn't start, the plugin returns to the previous one and that
 * version is never tried again.
 */
import { isNative, nativePlatform, SITE } from './platform';
import { isMusicPlaying } from './mediaControls';

interface Manifest {
    time: number;
    native: Record<string, string>;
    files: { file_name: string; file_hash: string; download_url: string }[];
}
interface Pending { id: string; time: number; native: string }

const BUILD = __APP_BUILD__;
const PENDING = 'qrougee:update-pending';
const TRYING = 'qrougee:update-trying';
const BAD = 'qrougee:update-bad';
const CHECK_EVERY = 15 * 60_000;
const AWAY_FOR = 10 * 60_000;

const enabled = isNative && BUILD.time > 0;
// Resolves to the module, never the plugin itself: a Capacitor plugin answers to
// any method name, `then` included, so a promise of one never resolves.
const updater = () => import('@capgo/capacitor-updater');

const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string | null) => {
    try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
    } catch { /* worst case it downloads again */ }
};

/** Newer than what's running, made for this app's native code, and not one that failed. */
const usable = (time: number, native: string | undefined) =>
    time > BUILD.time && native === BUILD.native[nativePlatform as 'ios' | 'android'] && String(time) !== read(BAD);

function pending(): Pending | null {
    try {
        const p = JSON.parse(read(PENDING) ?? 'null') as Pending | null;
        return p?.id && usable(p.time, p.native) ? p : null;
    } catch {
        return null;
    }
}

async function apply(): Promise<void> {
    const p = pending();
    write(PENDING, null);
    if (!p) return;
    write(TRYING, String(p.time));
    try {
        await (await updater()).CapacitorUpdater.set({ id: p.id });
        // Reloading. Give it a moment, then carry on with this version regardless.
        await new Promise(r => setTimeout(r, 4000));
    } catch {
        write(TRYING, null); // no longer on disk; it will be downloaded again
    }
}

/** Before the first render: switch to an update downloaded last time. */
export async function beforeStart(): Promise<void> {
    if (!enabled) return;
    const trying = read(TRYING);
    if (trying && trying !== String(BUILD.time)) {
        // We switched to that version and woke up in this one: it was rolled back.
        write(BAD, trying);
        write(TRYING, null);
    }
    if (pending()) await apply();
}

let checking = false;
let checkedAt = 0;

async function check(): Promise<void> {
    if (checking || Date.now() - checkedAt < CHECK_EVERY) return;
    checking = true;
    try {
        const res = await fetch(`${SITE}/app-update.json?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return;
        const m = await res.json() as Manifest;
        checkedAt = Date.now();
        const native = m.native?.[nativePlatform];
        if (!Array.isArray(m.files) || !m.files.length || !usable(m.time, native)) return;
        const old = pending();
        if (old && old.time >= m.time) return;
        const { CapacitorUpdater } = await updater();
        // Files already in the app are reused; every file is checked against its hash.
        const bundle = await CapacitorUpdater.download({
            url: `${SITE}/app-update.json`, version: `1.0.${m.time}`, manifest: m.files,
        });
        write(PENDING, JSON.stringify({ id: bundle.id, time: m.time, native } satisfies Pending));
        if (old) await CapacitorUpdater.delete({ id: old.id }).catch(() => {});
    } catch { /* offline, or the site was mid-deploy: next check */ } finally {
        checking = false;
    }
}

/** Something a reload would lose: music, a release or wallet in progress, a sheet, typed text. */
function busy(): boolean {
    if (isMusicPlaying() || /^\/(upload|wallet|trade|apply)/.test(window.location.pathname)) return true;
    if (document.querySelector('.qr-sheet, .sidebar-overlay, [role="dialog"]')) return true;
    return [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('textarea, input')].some(
        el => !['checkbox', 'radio', 'range', 'hidden', 'file'].includes(el.type) && el.value.trim() !== '');
}

/** Once the app has started properly: confirm this version works, then look for updates. */
export async function afterStart(): Promise<void> {
    if (!enabled) return;
    try {
        await (await updater()).CapacitorUpdater.notifyAppReady();
        write(TRYING, null);
    } catch { /* the plugin rolls back on its own if this never gets through */ }
    void check();
    const { App } = await import('@capacitor/app');
    let leftAt = 0;
    await App.addListener('appStateChange', ({ isActive }) => {
        if (!isActive) { leftAt = Date.now(); return; }
        if (leftAt && Date.now() - leftAt > AWAY_FOR && pending() && !busy()) void apply();
        else void check();
    });
}
