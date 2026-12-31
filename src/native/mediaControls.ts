/**
 * Lock screen, notification and headphone controls. Browsers and the iPhone app
 * have the Media Session API; Android's in-app browser doesn't, so there a
 * plugin does it (and keeps the app alive while music plays in the background).
 */
import type { Track } from '../data/mockData';
import { isNative, nativePlatform, SITE } from './platform';

export interface MediaHandlers {
    play: () => void;
    pause: () => void;
    next: () => void;
    prev: () => void;
    seekTo: (seconds: number) => void;
}

const usePlugin = isNative && nativePlatform === 'android';
const plugin = () => import('@capgo/capacitor-media-session');

let playing = false;
/** Whether music is playing right now (an update must not interrupt it). */
export const isMusicPlaying = () => playing;

export function setMediaHandlers(h: MediaHandlers): void {
    const actions = {
        play: () => h.play(),
        pause: () => h.pause(),
        nexttrack: () => h.next(),
        previoustrack: () => h.prev(),
        seekto: (d: { seekTime?: number | null }) => { if (typeof d.seekTime === 'number') h.seekTo(d.seekTime); },
    };
    const names = Object.keys(actions) as (keyof typeof actions)[];
    if (usePlugin) {
        void plugin().then(({ MediaSession }) => {
            for (const action of names) MediaSession.setActionHandler({ action }, actions[action]).catch(() => {});
        });
        return;
    }
    if (!('mediaSession' in navigator)) return;
    for (const action of names) {
        try { navigator.mediaSession.setActionHandler(action, actions[action]); } catch { /* not supported here */ }
    }
}

export function showTrack(track: Track | null): void {
    const cover = track?.coverUrl ? new URL(track.coverUrl, isNative ? SITE : window.location.href).href : '';
    const meta = {
        title: track?.title ?? '', artist: track?.artist ?? '', album: 'qRougee',
        artwork: cover.startsWith('http') ? [{ src: cover, sizes: '512x512' }] : [],
    };
    if (usePlugin) void plugin().then(({ MediaSession }) => MediaSession.setMetadata(meta)).catch(() => {});
    else if ('mediaSession' in navigator) navigator.mediaSession.metadata = track ? new MediaMetadata(meta) : null;
}

export function showPlayback(isPlaying: boolean, hasTrack: boolean, position: number, duration: number): void {
    playing = isPlaying;
    const playbackState = !hasTrack ? 'none' : isPlaying ? 'playing' : 'paused';
    const pos = duration > 0 && isFinite(duration)
        ? { duration, position: Math.min(Math.max(0, position), duration), playbackRate: 1 } : null;
    if (usePlugin) {
        void plugin().then(async ({ MediaSession }) => {
            await MediaSession.setPlaybackState({ playbackState });
            if (pos) await MediaSession.setPositionState(pos);
        }).catch(() => {});
        return;
    }
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.playbackState = playbackState;
    try { if (pos) navigator.mediaSession.setPositionState(pos); } catch { /* not supported here */ }
}
