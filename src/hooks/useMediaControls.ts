import { useEffect, useRef } from 'react';
import { usePlayer } from './usePlayer';
import { setMediaHandlers, showPlayback, showTrack } from '../native/mediaControls';

/** Shows what's playing on the lock screen and runs its buttons. */
export function useMediaControls() {
    const p = usePlayer();
    const { currentTrack, isPlaying, progress, duration } = p;
    const latest = useRef(p);
    useEffect(() => { latest.current = p; });

    useEffect(() => {
        setMediaHandlers({
            play: () => latest.current.resume(),
            pause: () => latest.current.pause(),
            next: () => latest.current.next(),
            prev: () => latest.current.prev(),
            seekTo: s => { const d = latest.current.duration; if (d > 0) latest.current.seek(s / d); },
        });
    }, []);

    useEffect(() => { showTrack(currentTrack); }, [currentTrack]);

    // The system counts along by itself; only correct it when something jumps.
    const shown = useRef({ key: '', position: 0, at: 0 });
    useEffect(() => {
        const key = `${currentTrack?.id}|${isPlaying}|${Math.round(duration)}`;
        const s = shown.current;
        const now = Date.now();
        const expected = s.position + (isPlaying ? (now - s.at) / 1000 : 0);
        if (key === s.key && Math.abs(progress - expected) < 1.5) return;
        shown.current = { key, position: progress, at: now };
        showPlayback(isPlaying, !!currentTrack, progress, duration);
    }, [currentTrack, isPlaying, progress, duration]);
}
