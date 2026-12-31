import { useMemo } from 'react';
import { usePlayer } from '../hooks/usePlayer';
import { formatDuration, type Track } from '../data/mockData';
import { getWaveform } from '../utils/waveform';

/** The song page's big waveform: shows how far in you are; tap or drag to seek. */
export default function SongWave({ track, onStart }: { track: Track; onStart: () => void }) {
    const { currentTrack, progress, duration, seek } = usePlayer();
    // Loud masters sit near the top the whole way through, which draws as a flat
    // block. Cubing keeps the song's real shape and makes the dips readable.
    const peaks = useMemo(() => getWaveform(track, 72).map(p => p ** 3), [track]);
    const isCurrent = currentTrack?.id === track.id;
    const total = (isCurrent && duration) || track.duration;
    const at = isCurrent && total > 0 ? Math.min(1, progress / total) : 0;

    const seekTo = (e: React.PointerEvent<HTMLDivElement>) => {
        const rect = e.currentTarget.getBoundingClientRect();
        seek(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)));
    };

    return (
        <div className="song-wave">
            <div
                className="song-wave-bars"
                role="slider"
                tabIndex={0}
                aria-label="Position in song"
                aria-valuemin={0}
                aria-valuemax={Math.round(total)}
                aria-valuenow={Math.round(at * total)}
                aria-valuetext={`${formatDuration(at * total)} of ${formatDuration(total)}`}
                onPointerDown={e => {
                    if (!isCurrent) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    seekTo(e);
                }}
                onPointerMove={e => { if (isCurrent && e.currentTarget.hasPointerCapture(e.pointerId)) seekTo(e); }}
                onClick={() => { if (!isCurrent) onStart(); }}
                onKeyDown={e => {
                    if (!isCurrent) {
                        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onStart(); }
                        return;
                    }
                    const step = e.key === 'ArrowRight' ? 5 : e.key === 'ArrowLeft' ? -5 : 0;
                    if (!step || !total) return;
                    e.preventDefault();
                    seek(Math.max(0, Math.min(1, (at * total + step) / total)));
                }}
            >
                {peaks.map((p, i) => (
                    <span
                        key={i}
                        className={(i + 0.5) / peaks.length <= at ? 'played' : undefined}
                        style={{ height: `${Math.max(6, Math.round(p * 100))}%` }}
                    />
                ))}
            </div>
            <div className="song-wave-times">
                <span>{at > 0 ? formatDuration(at * total) : '0:00'}</span>
                <span>{formatDuration(total)}</span>
            </div>
        </div>
    );
}
