import { createContext, useContext, useState, useCallback, useEffect, useRef, type ReactNode } from 'react';
import type { Track } from '../data/mockData';

const FREE_PLAYS = 3;
/** Seconds actually heard before it counts as a play (half of a shorter track). */
const PLAY_COUNTS_AFTER = 5;
const PLAY_COUNTS_KEY = 'qrougee_play_counts';

/* ── helpers ─────────────────────────────────────────── */

function getPlayCounts(): Record<string, number> {
    try {
        return JSON.parse(localStorage.getItem(PLAY_COUNTS_KEY) || '{}');
    } catch {
        return {};
    }
}

function incrementPlayCount(trackId: string): number {
    const counts = getPlayCounts();
    counts[trackId] = (counts[trackId] || 0) + 1;
    localStorage.setItem(PLAY_COUNTS_KEY, JSON.stringify(counts));
    return counts[trackId];
}

function getPlayCount(trackId: string): number {
    return getPlayCounts()[trackId] || 0;
}

/* ── types ───────────────────────────────────────────── */

interface GatedTrackInfo {
    track: Track;
    playCount: number;
    maxFree: number;
    tokenBalance: number;
    requiredBalance: number;
}

type RepeatMode = 'off' | 'all' | 'one';

interface PlayerState {
    currentTrack: Track | null;
    queue: Track[];
    isPlaying: boolean;
    progress: number;
    duration: number;
    volume: number;
    shuffle: boolean;
    repeat: RepeatMode;
    autoplay: boolean;
}

/** Supplies "radio" tracks to keep playback going when the queue runs out. */
type RadioProvider = (current: Track | null, excludeIds: Set<string>) => Track[];

/** Index of the next track to play given shuffle. Returns the same index for a
 *  single-item queue. (Caller handles repeat/stop semantics.) */
function nextIndex(len: number, idx: number, shuffle: boolean): number {
    if (len <= 1) return idx;
    if (shuffle) {
        let j = idx;
        while (j === idx) j = Math.floor(Math.random() * len);
        return j;
    }
    return (idx + 1) % len;
}

interface PlayerContextType extends PlayerState {
    play: (track: Track, queue?: Track[]) => void;
    pause: () => void;
    resume: () => void;
    togglePlay: () => void;
    next: () => void;
    prev: () => void;
    seek: (pct: number) => void;
    setVolume: (vol: number) => void;
    toggleShuffle: () => void;
    cycleRepeat: () => void;
    toggleAutoplay: () => void;
    setRadioProvider: (fn: RadioProvider) => void;
    // Play gating
    gatedTrack: GatedTrackInfo | null;
    dismissGate: () => void;
    setTokenBalanceChecker: (checker: (wallet: string, symbol: string) => Promise<number>) => void;
    setWalletPublicKey: (key: string | null) => void;
    setPlayRecorder: (recorder: (trackId: string) => Promise<boolean>) => void;
}

const PlayerContext = createContext<PlayerContextType | null>(null);

export function PlayerProvider({ children }: { children: ReactNode }) {
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const animRef = useRef<number>(0);
    const balanceCheckerRef = useRef<((wallet: string, symbol: string) => Promise<number>) | null>(null);
    const walletKeyRef = useRef<string | null>(null);
    const playRecorderRef = useRef<((trackId: string) => Promise<boolean>) | null>(null);
    const recordedPlaysRef = useRef<Set<string>>(new Set());
    /** What's loaded, and how much of it has been heard. */
    const heardRef = useRef({ trackId: '', seconds: 0, at: 0 });
    const radioProviderRef = useRef<RadioProvider | null>(null);

    const [state, setState] = useState<PlayerState>({
        currentTrack: null,
        queue: [],
        isPlaying: false,
        progress: 0,
        duration: 0,
        volume: 0.75,
        shuffle: false,
        repeat: 'off',
        autoplay: true,
    });

    const [gatedTrack, setGatedTrack] = useState<GatedTrackInfo | null>(null);

    // Create audio element once
    useEffect(() => {
        const audio = new Audio();
        audio.volume = 0.75;
        audio.preload = 'auto';
        audioRef.current = audio;

        return () => {
            audio.pause();
            audio.src = '';
        };
    }, []);

    // Progress update loop — a self-scheduling requestAnimationFrame loop; the
    // recursive reference to updateProgress is intentional, not a mutation bug.
    /* eslint-disable react-hooks/immutability */
    const updateProgress = useCallback(() => {
        const audio = audioRef.current;
        if (audio && !audio.paused && !audio.ended) {
            setState(prev => ({
                ...prev,
                progress: audio.currentTime,
                duration: audio.duration && isFinite(audio.duration) ? audio.duration : prev.duration,
            }));
        }
        animRef.current = requestAnimationFrame(updateProgress);
    }, []);
    /* eslint-enable react-hooks/immutability */

    useEffect(() => {
        if (state.isPlaying) {
            animRef.current = requestAnimationFrame(updateProgress);
        } else {
            cancelAnimationFrame(animRef.current);
        }
        return () => cancelAnimationFrame(animRef.current);
    }, [state.isPlaying, updateProgress]);

    function loadAndPlay(track: Track, vol: number) {
        const audio = audioRef.current;
        if (!audio) return;
        heardRef.current = { trackId: track.id, seconds: 0, at: 0 };

        if (track.audioUrl) {
            // encodeURI so already-minted tracks whose IPFS URL has raw spaces / em-dash still
            // load (safe URLs pass through unchanged).
            audio.src = encodeURI(track.audioUrl);
            audio.volume = vol;
            audio.play().catch(() => {});
        } else {
            audio.pause();
            audio.removeAttribute('src');
        }
    }

    // Check if a play is allowed (gating logic)
    const checkPlayGate = useCallback(async (track: Track): Promise<boolean> => {
        // No token symbol, or the artist opted into free streaming = no gating.
        if (!track.tokenSymbol || track.freeStream) return true;

        const threshold = track.playGateThreshold || 50; // default from spec
        const currentPlays = getPlayCount(track.id);

        // Still have free plays?
        if (currentPlays < FREE_PLAYS) return true;

        // No wallet = can't check balance → gate
        const wallet = walletKeyRef.current;
        if (!wallet) {
            setGatedTrack({
                track,
                playCount: currentPlays,
                maxFree: FREE_PLAYS,
                tokenBalance: 0,
                requiredBalance: threshold,
            });
            return false;
        }

        // Check on-chain token balance
        let balance = 0;
        if (balanceCheckerRef.current) {
            try {
                balance = await balanceCheckerRef.current(wallet, track.tokenSymbol);
            } catch {
                balance = 0;
            }
        }

        if (balance >= threshold) return true;

        // Insufficient balance → gate
        setGatedTrack({
            track,
            playCount: currentPlays,
            maxFree: FREE_PLAYS,
            tokenBalance: balance,
            requiredBalance: threshold,
        });
        return false;
    }, []);

    // Count a play once a few seconds were really heard, however the track was
    // started (tapped, next, autoplay). Once per track until the page closes.
    useEffect(() => {
        const audio = audioRef.current;
        if (!audio) return;
        const onTime = () => {
            const h = heardRef.current;
            const step = audio.currentTime - h.at;
            h.at = audio.currentTime;
            if (step > 0 && step < 2) h.seconds += step; // a bigger jump is a seek
            const need = Math.min(PLAY_COUNTS_AFTER, (audio.duration || Infinity) / 2);
            if (!h.trackId || h.seconds < need || !playRecorderRef.current || recordedPlaysRef.current.has(h.trackId)) return;
            const id = h.trackId;
            recordedPlaysRef.current.add(id);
            h.seconds = -15; // if it fails, try again a little later
            playRecorderRef.current(id).then(ok => { if (!ok) recordedPlaysRef.current.delete(id); });
        };
        audio.addEventListener('timeupdate', onTime);
        return () => audio.removeEventListener('timeupdate', onTime);
    }, []);

    // Calls, unplugged headphones and other apps pause the audio without asking us.
    useEffect(() => {
        const audio = audioRef.current;
        if (!audio) return;
        const follow = () => {
            if (audio.ended || !audio.src) return;
            const isPlaying = !audio.paused;
            setState(prev => (prev.isPlaying === isPlaying || !prev.currentTrack ? prev : { ...prev, isPlaying }));
        };
        audio.addEventListener('play', follow);
        audio.addEventListener('pause', follow);
        return () => {
            audio.removeEventListener('play', follow);
            audio.removeEventListener('pause', follow);
        };
    }, []);

    // Auto-advance on track end
    useEffect(() => {
        const audio = audioRef.current;
        if (!audio) return;

        const handleEnded = () => {
            setState(prev => {
                if (prev.queue.length === 0 || !prev.currentTrack) {
                    return { ...prev, isPlaying: false, progress: 0 };
                }
                // Repeat-one: replay the current track.
                if (prev.repeat === 'one') {
                    loadAndPlay(prev.currentTrack, prev.volume);
                    return { ...prev, progress: 0, isPlaying: !!prev.currentTrack.audioUrl };
                }
                const idx = prev.queue.findIndex(t => t.id === prev.currentTrack!.id);
                // Reached the end of a sequential queue with repeat off.
                if (!prev.shuffle && idx === prev.queue.length - 1 && prev.repeat === 'off') {
                    // Autoplay/radio: keep going with related tracks instead of stopping.
                    if (prev.autoplay && radioProviderRef.current) {
                        const existing = new Set(prev.queue.map(t => t.id));
                        const more = radioProviderRef.current(prev.currentTrack, existing)
                            .filter(t => t.audioUrl && !existing.has(t.id));
                        if (more.length > 0) {
                            const nextTrack = more[0];
                            loadAndPlay(nextTrack, prev.volume);
                            return {
                                ...prev,
                                queue: [...prev.queue, ...more],
                                currentTrack: nextTrack,
                                isPlaying: !!nextTrack.audioUrl,
                                progress: 0,
                                duration: nextTrack.duration,
                            };
                        }
                    }
                    return { ...prev, isPlaying: false, progress: 0 };
                }
                const nextTrack = prev.queue[nextIndex(prev.queue.length, idx, prev.shuffle)];
                // Note: auto-advance doesn't gate (they already committed to listening)
                loadAndPlay(nextTrack, prev.volume);
                return {
                    ...prev,
                    currentTrack: nextTrack,
                    isPlaying: !!nextTrack.audioUrl,
                    progress: 0,
                    duration: nextTrack.duration,
                };
            });
        };

        audio.addEventListener('ended', handleEnded);
        return () => audio.removeEventListener('ended', handleEnded);
    }, []);

    const play = useCallback((track: Track, queue?: Track[]) => {
        if (!track.audioUrl) return; // a picture NFT: keep what's playing

        // Increment play count
        incrementPlayCount(track.id);

        // Check gate asynchronously
        checkPlayGate(track).then(allowed => {
            if (!allowed) return; // Modal will show

            setState(prev => {
                // Songs only: picture NFTs have no audio, and reaching one would
                // stop the music.
                const newQueue = (queue || prev.queue).filter(t => t.audioUrl);
                loadAndPlay(track, prev.volume);
                return {
                    ...prev,
                    currentTrack: track,
                    queue: newQueue,
                    isPlaying: !!track.audioUrl,
                    progress: 0,
                    duration: track.duration,
                };
            });
        });
    }, [checkPlayGate]);

    const pause = useCallback(() => {
        audioRef.current?.pause();
        setState(prev => ({ ...prev, isPlaying: false }));
    }, []);

    const resume = useCallback(() => {
        const audio = audioRef.current;
        if (audio && audio.src) {
            audio.play().catch(() => {});
        }
        setState(prev => (prev.currentTrack ? { ...prev, isPlaying: true } : prev));
    }, []);

    const togglePlay = useCallback(() => {
        setState(prev => {
            if (!prev.currentTrack) return prev;
            const audio = audioRef.current;
            if (prev.isPlaying) {
                audio?.pause();
            } else if (audio?.src) {
                audio.play().catch(() => {});
            }
            return { ...prev, isPlaying: !prev.isPlaying };
        });
    }, []);

    const next = useCallback(() => {
        setState(prev => {
            if (!prev.currentTrack || prev.queue.length === 0) return prev;
            const idx = prev.queue.findIndex(t => t.id === prev.currentTrack!.id);
            // Manual skip always advances (wraps); shuffle picks a random other track.
            const nextTrack = prev.queue[nextIndex(prev.queue.length, idx, prev.shuffle)];
            loadAndPlay(nextTrack, prev.volume);
            return {
                ...prev,
                currentTrack: nextTrack,
                isPlaying: !!nextTrack.audioUrl,
                progress: 0,
                duration: nextTrack.duration,
            };
        });
    }, []);

    const prev = useCallback(() => {
        setState(prev => {
            if (!prev.currentTrack || prev.queue.length === 0) return prev;
            const idx = prev.queue.findIndex(t => t.id === prev.currentTrack!.id);
            const prevTrack = prev.queue[(idx - 1 + prev.queue.length) % prev.queue.length];
            loadAndPlay(prevTrack, prev.volume);
            return {
                ...prev,
                currentTrack: prevTrack,
                isPlaying: !!prevTrack.audioUrl,
                progress: 0,
                duration: prevTrack.duration,
            };
        });
    }, []);

    const seek = useCallback((pct: number) => {
        const audio = audioRef.current;
        if (audio && audio.duration && isFinite(audio.duration)) {
            audio.currentTime = pct * audio.duration;
        }
        setState(prev => ({
            ...prev,
            progress: pct * (audio?.duration && isFinite(audio.duration) ? audio.duration : prev.duration),
        }));
    }, []);

    const setVolume = useCallback((vol: number) => {
        const clamped = Math.max(0, Math.min(1, vol));
        if (audioRef.current) {
            audioRef.current.volume = clamped;
        }
        setState(prev => ({ ...prev, volume: clamped }));
    }, []);

    const toggleShuffle = useCallback(() => {
        setState(prev => ({ ...prev, shuffle: !prev.shuffle }));
    }, []);

    const cycleRepeat = useCallback(() => {
        setState(prev => ({
            ...prev,
            repeat: prev.repeat === 'off' ? 'all' : prev.repeat === 'all' ? 'one' : 'off',
        }));
    }, []);

    const toggleAutoplay = useCallback(() => {
        setState(prev => ({ ...prev, autoplay: !prev.autoplay }));
    }, []);

    const setRadioProvider = useCallback((fn: RadioProvider) => {
        radioProviderRef.current = fn;
    }, []);

    const dismissGate = useCallback(() => setGatedTrack(null), []);

    const setTokenBalanceChecker = useCallback(
        (checker: (wallet: string, symbol: string) => Promise<number>) => {
            balanceCheckerRef.current = checker;
        }, []
    );

    const setWalletPublicKey = useCallback((key: string | null) => {
        walletKeyRef.current = key;
    }, []);

    const setPlayRecorder = useCallback(
        (recorder: (trackId: string) => Promise<boolean>) => {
            playRecorderRef.current = recorder;
        }, []
    );

    return (
        <PlayerContext.Provider
            value={{
                ...state,
                play,
                pause,
                resume,
                togglePlay,
                next,
                prev,
                seek,
                setVolume,
                toggleShuffle,
                cycleRepeat,
                toggleAutoplay,
                setRadioProvider,
                gatedTrack,
                dismissGate,
                setTokenBalanceChecker,
                setWalletPublicKey,
                setPlayRecorder,
            }}
        >
            {children}
        </PlayerContext.Provider>
    );
}

// eslint-disable-next-line react-refresh/only-export-components -- hook co-located with its provider
export function usePlayer() {
    const ctx = useContext(PlayerContext);
    if (!ctx) throw new Error('usePlayer must be used within PlayerProvider');
    return ctx;
}
