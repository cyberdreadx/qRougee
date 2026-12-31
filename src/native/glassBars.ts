/**
 * On iOS 26+ the app draws the tab bar and mini player itself, with Apple's
 * real Liquid Glass: it bends what's behind it, which web code can't do. See
 * ios/App/App/GlassBars.swift.
 *
 * The web versions stay in the page and stay in charge: they decide where each
 * bar sits and what it shows, and are only made invisible while the native one
 * is on screen. When something covers them (a menu, a sheet, a tip) the native
 * bar steps aside and the web one is seen instead.
 */
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export type GlassTab = 'home' | 'search' | 'upload' | 'library' | 'wallet';

interface Place { visible: boolean; animated: boolean; x: number; y: number; width: number; height: number }
interface GlassState {
    dark: boolean;
    tabs: Place & { active: GlassTab | '' };
    player: Place & { title: string; artist: string; cover: string; playing: boolean };
}
type GlassEvent = 'tab' | 'playerOpen' | 'playerToggle' | 'playerNext';

interface GlassBarsPlugin {
    update(state: GlassState): Promise<{ available: boolean }>;
    addListener(event: GlassEvent, fn: (e: { tab?: GlassTab }) => void): Promise<PluginListenerHandle>;
}

/** Set by the app before any script runs, only on iOS 26+. */
export const hasGlassBars = typeof window !== 'undefined'
    && (window as unknown as { __qrougeeGlassBars?: boolean }).__qrougeeGlassBars === true;

const GlassBars = registerPlugin<GlassBarsPlugin>('GlassBars');

const live = {
    active: '' as GlassTab | '',
    track: { title: '', artist: '', cover: '', playing: false },
};
let resync = () => {};

export function setGlassTab(tab: GlassTab | ''): void { live.active = tab; resync(); }
export function setGlassTrack(track: typeof live.track): void { live.track = track; resync(); }

export function onGlass(event: GlassEvent, fn: (e: { tab?: GlassTab }) => void): () => void {
    if (!hasGlassBars) return () => {};
    const sub = GlassBars.addListener(event, fn);
    return () => { sub.then(h => h.remove()).catch(() => {}); };
}

const HIDDEN: Place = { visible: false, animated: false, x: 0, y: 0, width: 0, height: 0 };

/** Where a web bar sits, and whether anything is drawn over it. */
function place(el: HTMLElement | null): Place {
    const r = el?.getBoundingClientRect();
    if (!el || !r || !r.width || !r.height) return HIDDEN;
    const clear = [0.15, 0.5, 0.85].every(f => {
        const top = document.elementFromPoint(r.left + r.width * f, r.top + r.height / 2);
        return !!top && el.contains(top);
    });
    return { visible: clear, animated: clear, x: r.left, y: r.top, width: r.width, height: r.height };
}

/** Keep the native bars matched to the page. Returns a function that stops it. */
export function startGlassBars(): () => void {
    if (!hasGlassBars) return () => {};
    const root = document.documentElement;
    root.toggleAttribute('data-glass-bars', true);
    let sent = '';
    let frame = 0;
    const sync = () => {
        frame = 0;
        const nav = document.querySelector<HTMLElement>('.mobile-nav');
        const player = document.querySelector<HTMLElement>('.player-bar');
        const typing = root.hasAttribute('data-kb-open');
        const phone = !!nav && nav.getBoundingClientRect().width > 0; // wide screens have a sidebar instead
        const away = root.hasAttribute('data-nav-hidden');
        const tabs = !phone || typing ? HIDDEN : away ? { ...place(nav), visible: false, animated: true } : place(nav);
        const mini = !phone || typing ? HIDDEN : place(player);
        nav?.toggleAttribute('data-native', tabs.visible || (away && phone));
        player?.toggleAttribute('data-native', mini.visible);
        const state: GlassState = {
            dark: root.dataset.theme === 'dark',
            tabs: { ...tabs, active: live.active },
            player: { ...mini, ...live.track },
        };
        const key = JSON.stringify(state);
        if (key === sent) return;
        sent = key;
        GlassBars.update(state).catch(() => {});
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(sync); };
    resync = schedule;
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { childList: true, subtree: true });
    mo.observe(root, { attributes: true, attributeFilter: ['data-nav-hidden', 'data-theme', 'data-kb-open'] });
    const timer = window.setInterval(schedule, 300); // overlays that only toggle a class
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
        resync = () => {};
        mo.disconnect();
        window.clearInterval(timer);
        window.removeEventListener('resize', schedule);
        cancelAnimationFrame(frame);
        root.toggleAttribute('data-glass-bars', false);
        GlassBars.update({ dark: true, tabs: { ...HIDDEN, active: '' }, player: { ...HIDDEN, title: '', artist: '', cover: '', playing: false } }).catch(() => {});
    };
}
