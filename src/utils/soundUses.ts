import { getNetworkId } from '../config/network';

/** RouGee's index of posts that use a song as their music (checked on chain). */
const SOUNDS_API = 'https://rougee-sounds.rougee.workers.dev';

/** How many RouGee posts use this track. 0 when none, or when it can't be reached. */
export async function countSoundUses(trackId: string): Promise<number> {
    try {
        const q = new URLSearchParams({ network: getNetworkId(), soundId: trackId });
        const res = await fetch(`${SOUNDS_API}/sound?${q}`);
        if (!res.ok) return 0;
        return Math.max(0, Number((await res.json()).count) || 0);
    } catch {
        return 0;
    }
}

/** The RouGee page listing those posts. */
export const soundUsesUrl = (trackId: string) => `https://rougee.app/sound/${encodeURIComponent(trackId)}`;
