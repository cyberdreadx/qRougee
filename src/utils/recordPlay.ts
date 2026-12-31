import { Wallet, type RougeChain } from '@rougechain/sdk';

/** Fired on window once a play has been counted; `detail` is the track id. */
export const PLAY_COUNTED_EVENT = 'qrougee:play-counted';

let listener: Wallet | null = null;

/**
 * Count one play of a track. The node wants every play signed but only keeps a
 * total, so it's signed with a throwaway key that lives until the page closes:
 * people without a wallet count too, wallet users never get a signing prompt,
 * and nobody's listening is tied to their wallet.
 */
export async function recordPlay(rc: RougeChain, trackId: string): Promise<boolean> {
    try {
        listener ??= Wallet.generateRandom();
        const res = await rc.social.recordPlay(listener, trackId);
        if (!res.success) return false;
        window.dispatchEvent(new CustomEvent(PLAY_COUNTED_EVENT, { detail: trackId }));
        return true;
    } catch {
        return false;
    }
}
