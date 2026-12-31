/**
 * What publishing a track costs, in XRGE. These are the flat fees the chain
 * charges for each transaction (rougechain-node: v2_binding.rs and main.rs).
 */
export const FEE_COLLECTION = 50;
export const FEE_MINT = 5;
export const FEE_TOKEN = 100;
export const FEE_POOL = 10;
export const FEE_SPLITTER = 10;
export const MIN_POOL_XRGE = 10;

export interface UploadCost {
    fees: number;
    /** Goes into the song's trading pool, it isn't a fee. */
    pool: number;
    total: number;
}

export function uploadCost(opts: { poolXrge: number; splitter: boolean; collectible: boolean }): UploadCost {
    const fees = FEE_COLLECTION + FEE_MINT + FEE_TOKEN + FEE_POOL
        + (opts.splitter ? FEE_SPLITTER : 0)
        + (opts.collectible ? FEE_COLLECTION : 0);
    const pool = Math.max(MIN_POOL_XRGE, Number(opts.poolXrge) || 0);
    return { fees, pool, total: fees + pool };
}

/** How much more XRGE is needed, rounded up. 0 when there's enough. */
export function xrgeShort(balance: number, total: number): number {
    return balance >= total ? 0 : Math.ceil(total - balance);
}
