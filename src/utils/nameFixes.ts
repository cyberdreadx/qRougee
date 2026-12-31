/**
 * Spelling fixes for artist names. A minted track can't be edited on-chain, so a
 * typo made at mint is corrected here, where the app shows it. Keyed by the
 * exact collection, so nobody else's tracks are touched.
 *
 * Shared with the Netlify share cards: no browser- or Node-only imports here.
 */
const FIXES: Record<string, { from: string; to: string }> = {
    // "AI Slop", minted Dec 2026.
    'col:df255dbddd5a257e:AISLONFT': { from: 'Cuberdreadx', to: 'Cyberdreadx' },
};

/** A name from this collection's on-chain data, with any known typo corrected. */
export function fixName(collectionId: string, name: string): string {
    const f = FIXES[collectionId];
    return f ? name.split(f.from).join(f.to) : name;
}

/** The artist in an /artist/:name link: links shared with the typo keep working. */
export function fixArtistLink(name: string): string {
    return Object.values(FIXES).find(f => f.from === name)?.to ?? name;
}
