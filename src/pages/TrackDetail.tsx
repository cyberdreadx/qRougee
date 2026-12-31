import { useParams, useNavigate, Link } from 'react-router-dom';
import { PLAY_COUNTED_EVENT } from '../utils/recordPlay';
import { countSoundUses, soundUsesUrl } from '../utils/soundUses';
import { useState, useEffect, useCallback } from 'react';
import { Play, Pause, ArrowLeft, ChevronLeft, ChevronDown, ChevronRight, Music, Share, Coins, Shield, Lock, ExternalLink, Heart, MessageCircle, Send, Trash2, Loader, EyeOff, Eye, Flame, Image as ImageIcon, Tag } from 'lucide-react';
import { usePlayer } from '../hooks/usePlayer';
import { useNftTracks } from '../hooks/useNftTracks';
import { useWallet } from '../hooks/useWallet';
import { useRougeChain } from '../hooks/useRougeChain';
import * as ext from '../utils/extensionSigner';
import { MOCK_TRACKS, formatDuration, type Track } from '../data/mockData';
import { explorerUrl } from '../utils/explorer';
import { useAnimeEntrance } from '../hooks/useAnimeEntrance';
import AddToPlaylist from '../components/AddToPlaylist';
import ArtistName from '../components/ArtistName';
import SongMenu, { type SongMenuItem } from '../components/SongMenu';
import SongWave from '../components/SongWave';
import TrackRow from '../components/TrackRow';
import CoverBackdrop from '../components/CoverBackdrop';
import { pubkeyToAddress } from '@rougechain/sdk';
import { getApiBase } from '../config/network';
import { getMarketplaceAddress } from '../config/marketplace';
import { findListingForNft, listNft, buyListing, cancelListing, formatPriceXrge, type Listing } from '../utils/marketplace';
import { getMarketplaceSales, salesForCollections, saleStats, enrichSale, type Sale } from '../utils/marketplaceActivity';
import type { TrackStats, SocialComment } from '@rougechain/sdk';
import { parseWholeAmount } from '../utils/chainNumbers';
import { collectibleMintOpts } from '../utils/artLock';

// Attribute keys that are app plumbing (media URLs, hashes, waveform data) or
// are already surfaced in their own sections — keep them out of the Traits grid.
const TRAIT_EXCLUDE = new Set([
    'name', 'title', 'artist', 'description', 'collaborators',
    'image', 'animation_url', 'audiourl', 'coverurl', 'waveform', 'audiohash',
    'royaltysplit', 'royaltypayees', 'tokensymbol', 'tokensupply',
    'playgatethreshold', 'premiumthreshold', 'previewstart', 'previewend',
    'genre', 'duration',
]);

function humanizeTraitKey(key: string): string {
    return key
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/[_-]+/g, ' ')
        .replace(/\b\w/g, c => c.toUpperCase())
        .trim();
}

/**
 * Build a curated, display-friendly trait list from a track's on-chain
 * attributes: Genre and Duration first, then any extra scalar attributes the
 * creator added (e.g. a custom BPM, key, or mood), skipping internal plumbing.
 */
function trackTraits(track: Track): { label: string; value: string }[] {
    const traits: { label: string; value: string }[] = [];
    if (track.genre && track.genre !== 'Unknown') traits.push({ label: 'Genre', value: track.genre });
    if (track.duration > 0) traits.push({ label: 'Duration', value: formatDuration(track.duration) });
    for (const [k, v] of Object.entries(track.attributes ?? {})) {
        if (TRAIT_EXCLUDE.has(k.toLowerCase())) continue;
        if (v == null || typeof v === 'object') continue; // skip arrays/objects (waveform, splits)
        const value = typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v).trim();
        if (!value) continue;
        traits.push({ label: humanizeTraitKey(k), value });
    }
    return traits;
}

export default function TrackDetail() {
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const { play, togglePlay, currentTrack, isPlaying } = usePlayer();
    const [needWallet, setNeedWallet] = useState<string | null>(null);
    const [shared, setShared] = useState(false);
    const { allTracksUnfiltered: nftTracks, playableTracks, isLoading: tracksLoading, refetch: refetchTracks } = useNftTracks();
    const { walletKeys, isExtensionWallet } = useWallet();
    const rc = useRougeChain();

    const allTracks = [...MOCK_TRACKS, ...nftTracks];
    const track = allTracks.find(t => t.id === id);

    // Social state
    const [stats, setStats] = useState<TrackStats>({ plays: 0, likes: 0, commentCount: 0, liked: false });
    const [comments, setComments] = useState<SocialComment[]>([]);
    const [commentBody, setCommentBody] = useState('');
    const [commentLoading, setCommentLoading] = useState(false);
    const [commentError, alertComment] = useState<string | null>(null);
    const [likeLoading, setLikeLoading] = useState(false);
    const [tipAmount, setTipAmount] = useState('');
    const [tipOpen, setTipOpen] = useState(false);
    const [tipLoading, setTipLoading] = useState(false);
    const [tipResult, setTipResult] = useState<string | null>(null);

    // Creator controls
    const [isHidden, setIsHidden] = useState(false);
    const [hideLoading, setHideLoading] = useState(false);
    const [burnConfirmOpen, setBurnConfirmOpen] = useState(false);
    const [burnLoading, setBurnLoading] = useState(false);

    // Sell / transfer state (priced transfer — declares salePrice so the chain pays royalties)
    const [sellOpen, setSellOpen] = useState(false);
    const [sellTo, setSellTo] = useState('');
    const [sellPrice, setSellPrice] = useState('');
    const [sellLoading, setSellLoading] = useState(false);
    const [sellResult, setSellResult] = useState<string | null>(null);
    const [saleRoyaltyBps, setSaleRoyaltyBps] = useState<number | null>(null);

    // A freshly minted track can lag chain indexing; retry a few times before "not found".
    const [notFoundRetries, setNotFoundRetries] = useState(0);

    // Royalty distribution (creator fans out accrued royalties to collaborators)
    const [distributeAmount, setDistributeAmount] = useState('');
    const [distributeLoading, setDistributeLoading] = useState(false);
    const [distributeResult, setDistributeResult] = useState<string | null>(null);

    // Collectible mint state
    const [collectibleCol, setCollectibleCol] = useState<{
        collection_id: string; mint_price?: number; public_mint?: boolean;
        minted: number; max_supply?: number;
        token_gate_symbol?: string; token_gate_amount?: number; discount_pct?: number;
        image?: string; frozen?: boolean; locked_art?: boolean;
    } | null>(null);
    const [collectibleMinting, setCollectibleMinting] = useState(false);
    const [collectibleMintResult, setCollectibleMintResult] = useState<string | null>(null);
    // True once the collectible-collection lookup has finished, so we can show an
    // "not available" state without flashing it while the lookup is still running.
    const [collectibleChecked, setCollectibleChecked] = useState(false);

    // Entrance animation. `collectibleChecked`/`collectibleCol` are in the deps so
    // the stagger re-runs and fades in the Collectible section once it mounts —
    // it loads after two async round-trips, long after the initial animation, and
    // would otherwise stay stuck at the CSS initial opacity:0 (invisible).
    const rootRef = useAnimeEntrance<HTMLDivElement>({
        staggerMs: 60, duration: 500,
        deps: [id, nftTracks.length, collectibleChecked, !!collectibleCol],
    });

    // Marketplace (escrow list/buy/cancel) — inert until a market address is configured
    const marketAddr = getMarketplaceAddress();
    const [listing, setListing] = useState<Listing | null>(null);
    const [listPrice, setListPrice] = useState('');
    const [sellerAddr, setSellerAddr] = useState('');
    const [marketBusy, setMarketBusy] = useState(false);
    const [marketMsg, setMarketMsgText] = useState<string | null>(null);
    const [marketOk, setMarketOk] = useState(false);
    // Explicit success/error state (colour used to be guessed from the words).
    const setMarketMsg = (text: string | null, ok = false) => { setMarketMsgText(text); setMarketOk(ok); };
    const [creatorMsg, setCreatorMsg] = useState<string | null>(null);
    const [pauseLoading, setPauseLoading] = useState(false);

    // Sales history for this track's NFTs (master + collectible), from contract events.
    const [sales, setSales] = useState<Sale[]>([]);

    useEffect(() => {
        if (!marketAddr || !track?.collectionId) { setSales([]); return; }
        let cancelled = false;
        (async () => {
            try {
                const all = await getMarketplaceSales(rc);
                const mine = salesForCollections(all, [track.collectionId, collectibleCol?.collection_id]);
                // Resolve buyer + timestamp for the ones we'll show.
                const enriched = await Promise.all(mine.slice(0, 25).map(enrichSale));
                if (!cancelled) setSales(enriched);
            } catch { /* leave empty */ }
        })();
        return () => { cancelled = true; };
    }, [marketAddr, track?.collectionId, collectibleCol?.collection_id, rc]);

    const loadSocial = useCallback(async () => {
        if (!id) return;
        try {
            const s = await rc.social.getTrackStats(id, walletKeys?.publicKey);
            setStats(s);
        } catch { /* ignore */ }
        try {
            const c = await rc.social.getComments(id, 50, 0);
            setComments(c);
        } catch { /* ignore */ }
    }, [id, walletKeys, rc]);

    // Fetch-on-mount social stats/comments; loadSocial setStates only after awaiting the network.
    useEffect(() => { loadSocial(); }, [loadSocial]);

    // Posts on RouGee using this song as their music. Shown apart from plays.
    const [uses, setUses] = useState<{ id: string; count: number } | null>(null);
    useEffect(() => {
        if (!id) return;
        let cancelled = false;
        countSoundUses(id).then(count => { if (!cancelled) setUses({ id, count }); });
        return () => { cancelled = true; };
    }, [id]);
    const usedIn = uses && uses.id === id ? uses.count : 0;

    // Your own play shows up in the count as soon as it's recorded.
    useEffect(() => {
        const onCounted = (e: Event) => { if ((e as CustomEvent).detail === id) loadSocial(); };
        window.addEventListener(PLAY_COUNTED_EVENT, onCounted);
        return () => window.removeEventListener(PLAY_COUNTED_EVENT, onCounted);
    }, [id, loadSocial]);

    // Look up the fan-mintable collectible collection for this track. The master's
    // symbol ends in `NFT` and the collectible's in `COL`, BUT the node truncates
    // the symbol inside a collection_id (e.g. `3EYEANFT` → `...:3EYEANF`), so we
    // can't derive the collectible id by string-swapping the id. Instead we read
    // the master's full symbol, swap NFT→COL on that, and find the collection with
    // that symbol under the same creator (same `col:<hash>:` id prefix).
    useEffect(() => {
        if (!track?.collectionId) return;
        const collectionId = track.collectionId;
        let cancelled = false;
        setCollectibleChecked(false);
        setCollectibleCol(null);
        (async () => {
            try {
                const masterRes = await fetch(`${getApiBase()}/nft/collection/${collectionId}`);
                if (!masterRes.ok) return;
                const master = await masterRes.json();
                const masterSym = String(master?.symbol || '');
                if (!/NFT$/.test(masterSym)) return; // not a track master collection
                const wantSym = masterSym.replace(/NFT$/, 'COL');
                const prefix = collectionId.slice(0, collectionId.lastIndexOf(':') + 1);

                const listRes = await fetch(`${getApiBase()}/nft/collections`);
                if (!listRes.ok) return;
                const data = await listRes.json();
                const cols = data?.collections ?? (Array.isArray(data) ? data : []);
                // Same symbol, same id prefix AND the same creator as the master.
                const col = cols.find((c: { symbol?: string; collection_id?: string; creator?: string }) =>
                    c.symbol === wantSym && String(c.collection_id || '').startsWith(prefix) &&
                    (!master?.creator || c.creator === master.creator),
                );
                // The node returns the mint count as `minted` (sometimes null) — normalize it.
                if (!cancelled && col && col.public_mint) {
                    setCollectibleCol({ ...col, minted: Number(col.minted ?? col.total_minted ?? 0) });
                }
            } catch (e) {
                console.warn('Collectible lookup error', track?.collectionId, e);
            } finally {
                if (!cancelled) setCollectibleChecked(true);
            }
        })();
        return () => { cancelled = true; };
    }, [track?.collectionId]);

    const handleCollectibleMint = async () => {
        if (!walletKeys || !collectibleCol || collectibleMinting) return;
        setCollectibleMinting(true);
        setCollectibleMintResult(null);
        try {
            // Art lock: always the collection's own cover, never other art.
            const mintOpts = collectibleMintOpts(
                collectibleCol,
                `${track!.title} — Collectible #${collectibleCol.minted + 1}`,
                { trackId: id },
            );
            const res = isExtensionWallet
                ? await ext.nftMint(walletKeys.publicKey, mintOpts)
                : await rc.nft.mint(walletKeys, mintOpts);
            if (res.success) {
                setCollectibleMintResult('Minted successfully!');
                setCollectibleCol(prev => prev ? { ...prev, minted: prev.minted + 1 } : prev);
            } else {
                setCollectibleMintResult((res as { error?: string }).error || 'Mint failed');
            }
        } catch (e) {
            setCollectibleMintResult(e instanceof Error ? e.message : 'Mint failed');
        }
        setCollectibleMinting(false);
    };

    const isCreator = !!(walletKeys && track?.creator && walletKeys.publicKey === track.creator);
    const isOwner = !!(walletKeys && track?.owner && walletKeys.publicKey === track.owner);

    // Creator: pause / resume collectible minting (nft_freeze_collection).
    const handleTogglePause = async () => {
        if (!walletKeys || !collectibleCol || pauseLoading) return;
        const frozen = !collectibleCol.frozen;
        setPauseLoading(true);
        setCollectibleMintResult(null);
        try {
            const res = isExtensionWallet
                ? await ext.nftFreezeCollection(walletKeys.publicKey, collectibleCol.collection_id, frozen)
                : await rc.nft.freezeCollection(walletKeys, { collectionId: collectibleCol.collection_id, frozen });
            if (res.success) {
                setCollectibleCol(prev => prev ? { ...prev, frozen } : prev);
                setCollectibleMintResult(frozen ? 'Minting paused.' : 'Minting resumed.');
            } else {
                setCollectibleMintResult(res.error || 'Could not change minting');
            }
        } catch (e) {
            setCollectibleMintResult(e instanceof Error ? e.message : 'Could not change minting');
        }
        setPauseLoading(false);
    };

    // ── Marketplace ───────────────────────────────────────────────
    // Contract calls are signed by either a local wallet (via the SDK) or the
    // extension/Qwalla bridge (ext.contractCall), so any connected wallet can
    // list / buy / cancel.
    const canSignContracts = !!walletKeys;
    const marketSigner = walletKeys
        ? { publicKey: walletKeys.publicKey, walletKeys, isExtension: isExtensionWallet }
        : null;

    const loadListing = useCallback(async () => {
        if (!marketAddr || !track?.collectionId || !track?.tokenId) { setListing(null); return; }
        const tokenIdNum = Number(track.tokenId.replace('tok_', ''));
        try {
            const l = await findListingForNft(rc, track.collectionId, tokenIdNum);
            setListing(l);
            if (l?.seller) {
                try { setSellerAddr(await pubkeyToAddress(l.seller)); } catch { setSellerAddr(l.seller); }
            }
        } catch (e) { console.warn('Marketplace listing load failed', e); }
    }, [marketAddr, track?.collectionId, track?.tokenId, rc]);

    useEffect(() => { loadListing(); }, [loadListing]);

    const handleList = async () => {
        if (!walletKeys || !track?.collectionId || !track?.tokenId || marketBusy) return;
        const p = parseFloat(listPrice);
        if (isNaN(p) || p <= 0) { setMarketMsg('Enter a price greater than 0'); return; }
        setMarketBusy(true); setMarketMsg(null);
        try {
            await listNft(rc, marketSigner!, track.collectionId, Number(track.tokenId.replace('tok_', '')), listPrice);
            setMarketMsg('Listed! It may take a moment to confirm on-chain.', true);
            setListPrice('');
            await loadListing();
        } catch (e) { setMarketMsg(e instanceof Error ? e.message : 'Listing failed'); }
        setMarketBusy(false);
    };

    const handleBuy = async () => {
        if (!walletKeys || !listing || marketBusy) return;
        setMarketBusy(true); setMarketMsg(null);
        try {
            await buyListing(rc, marketSigner!, listing);
            setMarketMsg('Purchased! The NFT is now in your wallet.', true);
            await loadListing();
            refetchTracks();
        } catch (e) { setMarketMsg(e instanceof Error ? e.message : 'Purchase failed'); }
        setMarketBusy(false);
    };

    const handleCancelListing = async () => {
        if (!walletKeys || !listing || marketBusy) return;
        setMarketBusy(true); setMarketMsg(null);
        try {
            await cancelListing(rc, marketSigner!, listing.listing);
            setMarketMsg('Listing cancelled.', true);
            await loadListing();
        } catch (e) { setMarketMsg(e instanceof Error ? e.message : 'Cancel failed'); }
        setMarketBusy(false);
    };

    // Load the collection royalty once, to preview what the sale will pay the creator.
    useEffect(() => {
        if (!sellOpen || !track?.collectionId || saleRoyaltyBps != null) return;
        rc.nft.getCollection(track.collectionId)
            .then(col => setSaleRoyaltyBps(col?.royalty_bps ?? 0))
            .catch(() => setSaleRoyaltyBps(0));
    }, [sellOpen, track?.collectionId, saleRoyaltyBps, rc]);

    // If the track isn't in the loaded set (e.g. just minted, indexing lag),
    // refetch a few times with a delay before concluding it doesn't exist.
    useEffect(() => {
        if (track || tracksLoading || !id || notFoundRetries >= 3) return;
        const t = setTimeout(() => {
            setNotFoundRetries(n => n + 1);
            refetchTracks();
        }, 2000);
        return () => clearTimeout(t);
    }, [track, tracksLoading, id, notFoundRetries, refetchTracks]);

    useEffect(() => {
        if (!isCreator || !walletKeys || !id) return;
        rc.social.getHiddenTracks(walletKeys.publicKey).then(ids => {
            setIsHidden(ids.includes(id));
        }).catch(() => {});
    }, [isCreator, walletKeys, id, rc]);

    const handleToggleHide = async () => {
        if (!walletKeys || !id || hideLoading) return;
        setHideLoading(true);
        try {
            const res = isExtensionWallet
                ? await ext.socialHideTrack(walletKeys.publicKey, id, !isHidden)
                : await rc.social.hideTrack(walletKeys, id, !isHidden);
            if (res.success) { setIsHidden(!isHidden); setCreatorMsg(null); }
            else setCreatorMsg(res.error || 'Could not change visibility');
        } catch (e) { setCreatorMsg(e instanceof Error ? e.message : 'Could not change visibility'); }
        setHideLoading(false);
    };

    const handleBurn = async () => {
        if (!walletKeys || !track?.collectionId || !track?.tokenId) return;
        setBurnLoading(true);
        try {
            const tokenIdNum = track.tokenId.replace('tok_', '');
            const res = isExtensionWallet
                ? await ext.nftBurn(walletKeys.publicKey, track.collectionId, tokenIdNum)
                : await rc.nft.burn(walletKeys, { collectionId: track.collectionId, tokenId: Number(tokenIdNum) });
            if (res.success) {
                navigate('/');
            } else {
                setCreatorMsg(res.error || 'Burn failed');
            }
        } catch (e) { setCreatorMsg(e instanceof Error ? e.message : 'Burn failed'); }
        setBurnLoading(false);
        setBurnConfirmOpen(false);
    };

    const handleSell = async () => {
        if (!walletKeys || !track?.collectionId || !track?.tokenId || sellLoading) return;
        const to = sellTo.trim();
        const price = parseFloat(sellPrice);
        if (!to) { setSellResult('Enter a recipient address'); return; }
        if (isNaN(price) || price < 0) { setSellResult('Enter a valid sale price'); return; }
        setSellLoading(true);
        setSellResult(null);
        try {
            const tokenIdNum = track.tokenId.replace('tok_', '');
            const res = isExtensionWallet
                ? await ext.nftTransfer(walletKeys.publicKey, track.collectionId, tokenIdNum, to, price)
                : await rc.nft.transfer(walletKeys, { collectionId: track.collectionId, tokenId: Number(tokenIdNum), to, salePrice: price });
            if (res.success) {
                setSellResult('Transferred! Redirecting…');
                setTimeout(() => navigate('/'), 1500);
            } else {
                setSellResult((res as { error?: string }).error || 'Transfer failed');
            }
        } catch (e) {
            setSellResult(e instanceof Error ? e.message : 'Transfer failed');
        }
        setSellLoading(false);
    };

    const handleDistribute = async () => {
        if (!walletKeys || !track?.royaltyPayees?.length || distributeLoading) return;
        let total: number;
        try { total = parseWholeAmount(distributeAmount, 'XRGE'); } catch (e) {
            setDistributeResult(e instanceof Error ? e.message : 'Enter an amount to distribute'); return;
        }
        setDistributeLoading(true);
        setDistributeResult(null);
        const payees = track.royaltyPayees;
        let paid = 0;
        const failures: string[] = [];
        for (const p of payees) {
            const share = Math.floor((total * p.pct) / 100);
            if (share <= 0 || !p.address.trim()) continue;
            try {
                const res = isExtensionWallet
                    ? await ext.transfer(walletKeys.publicKey, { to: p.address.trim(), amount: share })
                    : await rc.transfer(walletKeys, { to: p.address.trim(), amount: share });
                if (res.success) paid += share;
                else failures.push(p.name || p.address.slice(0, 10));
            } catch {
                failures.push(p.name || p.address.slice(0, 10));
            }
        }
        setDistributeResult(
            failures.length
                ? `Sent ${paid} XRGE. Failed: ${failures.join(', ')}`
                : `Distributed ${paid} XRGE to ${payees.length} collaborator${payees.length > 1 ? 's' : ''}.`
        );
        if (!failures.length) setDistributeAmount('');
        setDistributeLoading(false);
    };

    const handleLike = async () => {
        if (!walletKeys || !id || likeLoading) return;
        setLikeLoading(true);
        try {
            const res = isExtensionWallet
                ? await ext.socialToggleLike(walletKeys.publicKey, id)
                : await rc.social.toggleLike(walletKeys, id);
            if (res.success) {
                // Both the SDK (submitTx) and the extension bridge nest the node's
                // response fields under `data`, so read liked/likes from there — the
                // top-level `liked`/`likes` the types advertise are never populated.
                const r = (res.data ?? res) as { liked?: boolean; likes?: number };
                setStats(prev => {
                    const liked = r.liked ?? !prev.liked;
                    // If the node didn't echo a count, derive it from the toggle
                    // direction so the number still moves without a refresh.
                    const likes = r.likes ?? Math.max(0, prev.likes + (liked ? 1 : -1));
                    return { ...prev, liked, likes };
                });
            }
        } catch { /* ignore */ }
        setLikeLoading(false);
    };

    const handleComment = async () => {
        if (!walletKeys || !id || !commentBody.trim() || commentLoading) return;
        setCommentLoading(true);
        try {
            const res = isExtensionWallet
                ? await ext.socialPostComment(walletKeys.publicKey, id, commentBody.trim())
                : await rc.social.postComment(walletKeys, id, commentBody.trim());
            // The posted comment is nested under `data` by both the SDK and the
            // extension bridge; the top-level `comment` the type advertises is
            // never set. Fall back to a locally-built comment so it renders
            // immediately even if the node doesn't echo the record back.
            const r = (res.data ?? res) as { comment?: SocialComment };
            if (res.success) {
                const posted: SocialComment = r.comment ?? {
                    id: `local-${Date.now()}`,
                    track_id: id,
                    wallet_pubkey: walletKeys.publicKey,
                    body: commentBody.trim(),
                    timestamp: new Date().toISOString(),
                };
                setComments(prev => [...prev, posted]);
                setCommentBody('');
                setStats(prev => ({ ...prev, commentCount: prev.commentCount + 1 }));
                alertComment(null);
            } else {
                alertComment(res.error || 'Could not post the comment');
            }
        } catch (e) { alertComment(e instanceof Error ? e.message : 'Could not post the comment'); }
        setCommentLoading(false);
    };

    const handleDeleteComment = async (commentId: string) => {
        if (!walletKeys) return;
        try {
            const res = isExtensionWallet
                ? await ext.socialDeleteComment(walletKeys.publicKey, commentId)
                : await rc.social.deleteComment(walletKeys, commentId);
            if (res.success) {
                setComments(prev => prev.filter(c => c.id !== commentId));
                setStats(prev => ({ ...prev, commentCount: Math.max(0, prev.commentCount - 1) }));
            } else {
                alertComment(res.error || 'Could not delete the comment');
            }
        } catch (e) { alertComment(e instanceof Error ? e.message : 'Could not delete the comment'); }
    };

    const handleTip = async () => {
        if (!walletKeys || !track?.owner || tipLoading) return;
        let amt: number;
        try { amt = parseWholeAmount(tipAmount, 'XRGE'); } catch (e) {
            setTipResult(e instanceof Error ? e.message : 'Enter an amount');
            return;
        }
        setTipLoading(true);
        setTipResult(null);
        try {
            const res = isExtensionWallet
                ? await ext.transfer(walletKeys.publicKey, { to: track.owner, amount: amt })
                : await rc.transfer(walletKeys, { to: track.owner, amount: amt });
            if (res.success) {
                setTipResult(`Sent ${amt} XRGE!`);
                setTipAmount('');
                setTimeout(() => { setTipResult(null); setTipOpen(false); }, 2000);
            } else {
                setTipResult(res.error || 'Tip failed');
            }
        } catch (e) {
            setTipResult(e instanceof Error ? e.message : 'Tip failed');
        }
        setTipLoading(false);
    };

    const stillSearching = !track && (tracksLoading || notFoundRetries < 3);

    if (!track) {
        return (
            <div className="page-container">
                <button className="btn btn-secondary" onClick={() => navigate(-1)}>
                    <ArrowLeft size={16} /> Back
                </button>
                <div className="empty-state" style={{ paddingTop: 80 }}>
                    {stillSearching ? (
                        <>
                            <Loader size={28} style={{ animation: 'spin 1s linear infinite' }} />
                            <h3 style={{ marginTop: 12 }}>Loading track…</h3>
                        </>
                    ) : (
                        <h3>Track not found</h3>
                    )}
                </div>
            </div>
        );
    }

    const isCurrent = currentTrack?.id === track.id;
    const isCurrentPlaying = isCurrent && isPlaying;
    const relatedTracks = playableTracks.filter(t => t.artist === track.artist && t.id !== track.id);
    const description = String(track.attributes?.description ?? '').trim();
    const released = track.mintDate
        ? new Date(`${track.mintDate}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
        : '';

    // Already loaded? Resume where it was instead of starting over.
    const togglePlayback = () => isCurrent ? togglePlay() : play(track, playableTracks);

    const share = async () => {
        const url = window.location.href;
        if (navigator.share) {
            await navigator.share({ title: `${track.title} by ${track.artist}`, url }).catch(() => { /* closed */ });
            return;
        }
        try {
            await navigator.clipboard.writeText(url);
            setShared(true);
            setTimeout(() => setShared(false), 2000);
        } catch { /* clipboard blocked */ }
    };

    const menuItems: SongMenuItem[] = [
        { label: 'Share', icon: <Share size={18} />, onSelect: share },
        ...(track.collectionId ? [{
            label: 'View on the explorer', icon: <ExternalLink size={18} />,
            onSelect: () => { window.open(explorerUrl('collection', track.collectionId!), '_blank', 'noopener'); },
        }] : []),
        ...(isOwner ? [{
            label: 'Sell or transfer', icon: <Tag size={18} />,
            onSelect: () => { setSellOpen(true); setSellResult(null); },
        }] : []),
        ...(isCreator ? [
            {
                label: isHidden ? 'Show in the app' : 'Hide from the app', disabled: hideLoading,
                icon: isHidden ? <Eye size={18} /> : <EyeOff size={18} />, onSelect: handleToggleHide,
            },
            { label: 'Burn NFT', icon: <Flame size={18} />, danger: true, onSelect: () => setBurnConfirmOpen(true) },
        ] : []),
    ];

    return (
        <div className="page-container song-page" ref={rootRef}>
            <CoverBackdrop image={track.coverUrl} opacity={0.35} fade="bottom" />
            <button className="song-back" onClick={() => navigate(-1)} aria-label="Back">
                <ChevronLeft />
            </button>

            <header className="song-head anime-stagger-item">
                <img className="song-cover" src={track.coverUrl} alt="" />
                <div className="song-head-text">
                    <h1>{track.title}</h1>
                    <Link className="song-artist" to={`/artist/${encodeURIComponent(track.artist)}`}>
                        <ArtistName creator={track.creator} fallback={track.artist} />
                    </Link>
                    <p className="song-meta">
                        {track.audioUrl && (
                            <span title={`${stats.plays.toLocaleString()} play${stats.plays !== 1 ? 's' : ''}`}>
                                <Play size={11} fill="currentColor" aria-label="Plays" /> {stats.plays.toLocaleString()}
                            </span>
                        )}
                        {track.duration > 0 && <span>{formatDuration(track.duration)}</span>}
                        {released && <span>{released}</span>}
                        {track.genre && track.genre !== 'Unknown' && <span>{track.genre}</span>}
                    </p>
                </div>
            </header>

            {track.audioUrl && <SongWave track={track} onStart={togglePlayback} />}

            <div className="song-actions">
                <button
                    className={`song-icon${stats.liked ? ' on' : ''}`}
                    onClick={() => walletKeys ? handleLike() : setNeedWallet('like songs')}
                    disabled={likeLoading}
                    aria-pressed={stats.liked}
                    aria-label={stats.liked ? 'Unlike' : 'Like'}
                >
                    <Heart fill={stats.liked ? 'currentColor' : 'none'} />
                    {stats.likes > 0 && stats.likes.toLocaleString()}
                </button>
                <button
                    className="song-icon"
                    onClick={() => document.getElementById('comments')?.scrollIntoView({ behavior: 'smooth' })}
                    aria-label="Comments"
                >
                    <MessageCircle />
                    {stats.commentCount > 0 && stats.commentCount.toLocaleString()}
                </button>
                <AddToPlaylist trackId={track.id} compact />
                {track.owner && (
                    <button
                        className="song-icon"
                        onClick={() => walletKeys ? setTipOpen(!tipOpen) : setNeedWallet('tip the artist')}
                        data-tip="track-tip"
                        aria-label="Tip the artist"
                    >
                        <Coins />
                    </button>
                )}
                <SongMenu items={menuItems} />
                {track.audioUrl && (
                    <button className="song-play" onClick={togglePlayback} aria-label={isCurrentPlaying ? 'Pause' : 'Play'}>
                        {isCurrentPlaying ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
                    </button>
                )}
            </div>

            {needWallet && !walletKeys && (
                <p className="song-note" role="status">
                    You need a wallet to {needWallet}. <Link to="/wallet">Set one up</Link>
                </p>
            )}
            {shared && <p className="song-note" role="status">Link copied</p>}

            {/* Tip modal */}
            {tipOpen && (
                <div style={{
                    marginTop: 12, padding: 16,
                    border: '1px solid var(--border)', borderRadius: 'var(--radius)',
                    background: 'var(--bg-secondary)', maxWidth: 360,
                }}>
                    <p className="text-sm" style={{ marginBottom: 8, fontWeight: 500 }}>Send a tip (XRGE)</p>
                    <div style={{ display: 'flex', gap: 8 }}>
                        <input
                            type="number"
                            className="form-input"
                            placeholder="Amount"
                            value={tipAmount}
                            onChange={e => setTipAmount(e.target.value)}
                            style={{ flex: 1 }}
                            min="0"
                            step="0.1"
                        />
                        <button className="btn btn-primary" onClick={handleTip} disabled={tipLoading || !tipAmount}>
                            {tipLoading ? <Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Send size={14} />}
                            Send
                        </button>
                    </div>
                    {tipResult && <p className="text-xs" style={{ marginTop: 6, color: tipResult.includes('Sent') ? '#16a34a' : '#dc2626' }}>{tipResult}</p>}
                </div>
            )}
            {/* Burn confirmation dialog */}
            {burnConfirmOpen && (
                <div style={{
                    marginTop: 12, padding: 16,
                    border: '1px solid #dc262680', borderRadius: 'var(--radius)',
                    background: 'rgba(220,38,38,0.05)',
                }}>
                    <p style={{ margin: '0 0 12px', fontWeight: 600, color: '#dc2626' }}>
                        Permanently burn this NFT?
                    </p>
                    <p className="text-sm text-muted" style={{ margin: '0 0 12px' }}>
                        This action is <strong>irreversible</strong>. The NFT will be deleted from the chain forever.
                    </p>
                    <div style={{ display: 'flex', gap: 8 }}>
                        <button className="btn btn-secondary" onClick={() => setBurnConfirmOpen(false)}>
                            Cancel
                        </button>
                        <button
                            className="btn btn-primary"
                            style={{ background: '#dc2626', borderColor: '#dc2626' }}
                            onClick={handleBurn}
                            disabled={burnLoading}
                        >
                            {burnLoading ? <Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Flame size={14} />}
                            Yes, Burn Forever
                        </button>
                    </div>
                </div>
            )}

            {creatorMsg && (
                <p className="text-xs" role="alert" style={{ color: '#dc2626', marginTop: 8 }}>{creatorMsg}</p>
            )}

            {/* Owner: sell / transfer (declares a sale price so the chain pays royalties) */}
            {isOwner && sellOpen && (
                <div style={{ marginTop: 12 }}>
                        <div style={{
                            padding: 16, border: '1px solid var(--border)',
                            borderRadius: 'var(--radius)', background: 'var(--surface)',
                        }}>
                            <p style={{ margin: '0 0 12px', fontWeight: 600 }}>Sell / transfer this track NFT</p>
                            <div style={{ marginBottom: 10 }}>
                                <label className="form-label" style={{ fontSize: '0.75rem' }}>Recipient address</label>
                                <input
                                    className="form-input"
                                    placeholder="rouge1… buyer address"
                                    value={sellTo}
                                    onChange={e => setSellTo(e.target.value)}
                                    style={{ fontFamily: 'monospace', fontSize: '0.75rem' }}
                                />
                            </div>
                            <div style={{ marginBottom: 10 }}>
                                <label className="form-label" style={{ fontSize: '0.75rem' }}>Sale price (XRGE)</label>
                                <input
                                    className="form-input"
                                    type="number"
                                    min="0"
                                    placeholder="0"
                                    value={sellPrice}
                                    onChange={e => setSellPrice(e.target.value)}
                                />
                            </div>
                            {(() => {
                                const price = parseFloat(sellPrice);
                                const bps = saleRoyaltyBps ?? 0;
                                if (isNaN(price) || price <= 0 || bps <= 0) return null;
                                const royalty = (price * bps) / 10000;
                                return (
                                    <p className="text-sm text-muted" style={{ margin: '0 0 12px' }}>
                                        Creator royalty ({(bps / 100).toFixed(bps % 100 ? 2 : 0)}%):{' '}
                                        <strong>{royalty.toLocaleString()} XRGE</strong> will be deducted from you
                                        on top of the 1 XRGE transfer fee.
                                    </p>
                                );
                            })()}
                            <p className="text-sm text-muted" style={{ margin: '0 0 12px', fontSize: '0.7rem' }}>
                                Note: the buyer's payment is arranged separately — this action transfers
                                ownership and pays the on-chain royalty. There is no escrow.
                            </p>
                            {sellResult && (
                                <p style={{
                                    margin: '0 0 12px', fontSize: '0.8rem', fontWeight: 500,
                                    color: sellResult.includes('Transferred') ? '#16a34a' : '#dc2626',
                                }}>
                                    {sellResult}
                                </p>
                            )}
                            <div style={{ display: 'flex', gap: 8 }}>
                                <button
                                    className="btn btn-primary"
                                    onClick={handleSell}
                                    disabled={sellLoading || !sellTo.trim() || !(parseFloat(sellPrice) >= 0)}
                                >
                                    {sellLoading ? <Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Tag size={14} />}
                                    Confirm transfer
                                </button>
                                <button
                                    className="btn btn-secondary"
                                    onClick={() => { setSellOpen(false); setSellResult(null); }}
                                    disabled={sellLoading}
                                >
                                    Cancel
                                </button>
                            </div>
                        </div>
                </div>
            )}

            {isHidden && (
                <div style={{
                    marginTop: 12, padding: '8px 14px',
                    background: 'rgba(234,179,8,0.1)', border: '1px solid rgba(234,179,8,0.3)',
                    borderRadius: 'var(--radius)', fontSize: '0.8125rem', color: '#eab308',
                    display: 'flex', alignItems: 'center', gap: 6,
                }}>
                    <EyeOff size={14} /> This track is hidden from the public feed
                </div>
            )}

            {description && <p className="song-desc">{description}</p>}

            {usedIn > 0 && (
                <a className="song-used" href={soundUsesUrl(track.id)} target="_blank" rel="noopener noreferrer">
                    <Music size={16} /> Used in {usedIn.toLocaleString()} post{usedIn !== 1 ? 's' : ''} on RouGee
                    <ChevronRight size={16} />
                </a>
            )}

            {track.tokenSymbol && (
                <div className="song-token anime-stagger-item">
                    <img src={track.coverUrl} alt="" />
                    <div>
                        <strong>{track.tokenSymbol}</strong>
                        <span>This song's own token</span>
                    </div>
                    <Link to={`/trade?token=${encodeURIComponent(track.tokenSymbol)}&direction=buy`} className="btn btn-primary" data-tip="track-buy">
                        Buy
                    </Link>
                </div>
            )}

            {/* Collectible Album Cover: fans see it once an edition exists */}
            {track.collectionId && (collectibleCol || (collectibleChecked && isCreator)) && (
                <div className="section anime-stagger-item" style={{ marginTop: 32 }}>
                    <h3 style={{ marginBottom: 16 }}>
                        <ImageIcon size={16} style={{ verticalAlign: -2, marginRight: 6 }} />
                        Collectible Album Cover
                    </h3>
                    {!collectibleCol ? (
                        <p className="text-sm text-muted">
                            This track doesn't have a fan-mintable collectible edition yet. Enable
                            collectibles when minting a track to let fans mint the album cover.
                        </p>
                    ) : (<>
                    <div className="chain-info" style={{ marginBottom: 16 }}>
                        <div className="chain-info-row">
                            <span className="chain-info-label">Minted</span>
                            <span className="chain-info-value">
                                {collectibleCol.minted}{collectibleCol.max_supply ? ` / ${collectibleCol.max_supply}` : ''}
                            </span>
                        </div>
                        <div className="chain-info-row">
                            <span className="chain-info-label">Price</span>
                            <span className="chain-info-value">{collectibleCol.mint_price ?? 0} XRGE</span>
                        </div>
                        <div className="chain-info-row">
                            <span className="chain-info-label">Art</span>
                            <span className="chain-info-value">
                                {collectibleCol.locked_art ? '🔒 Locked on chain (every mint is this cover)' : 'Cover only (enforced by qRougee)'}
                            </span>
                        </div>
                        {collectibleCol.token_gate_symbol && (
                            <div className="chain-info-row">
                                <span className="chain-info-label">Holder Discount</span>
                                <span className="chain-info-value">
                                    Hold {collectibleCol.token_gate_amount ?? 1} {collectibleCol.token_gate_symbol} for
                                    {' '}
                                    {(collectibleCol.discount_pct ?? 100) >= 100
                                        ? 'free mint'
                                        : `${collectibleCol.discount_pct}% off`}
                                </span>
                            </div>
                        )}
                    </div>
                    {collectibleCol.frozen ? (
                        <p className="text-sm text-muted" style={{ textAlign: 'center' }}>Minting is paused by the artist.</p>
                    ) : (!collectibleCol.max_supply || collectibleCol.minted < collectibleCol.max_supply) ? (
                        <button
                            className="btn btn-primary"
                            onClick={handleCollectibleMint}
                            disabled={collectibleMinting || !walletKeys}
                            style={{ width: '100%', padding: '12px 20px' }}
                        >
                            {collectibleMinting
                                ? <><Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> Minting...</>
                                : <><ImageIcon size={14} /> Mint Album Cover</>}
                        </button>
                    ) : (
                        <p className="text-sm text-muted" style={{ textAlign: 'center' }}>Sold out!</p>
                    )}
                    {isCreator && (
                        <button className="btn btn-secondary" onClick={handleTogglePause} disabled={pauseLoading}
                            style={{ width: '100%', marginTop: 8 }}>
                            {pauseLoading ? 'Working…' : collectibleCol.frozen ? 'Resume minting' : 'Pause minting'}
                        </button>
                    )}
                    {collectibleMintResult && (
                        <p className="text-xs" role="status" style={{
                            marginTop: 8, textAlign: 'center',
                            color: /^(Minted|Minting (paused|resumed))/.test(collectibleMintResult) ? '#16a34a' : '#dc2626',
                        }}>
                            {collectibleMintResult}
                        </p>
                    )}
                    </>)}
                </div>
            )}

            {/* Marketplace — escrow list / buy / cancel (hidden until a market address is set) */}
            {marketAddr && (isOwner || listing?.active) && (
                <div className="section anime-stagger-item" style={{ marginTop: 32 }}>
                    <h3 style={{ marginBottom: 16 }}>
                        <Tag size={16} style={{ verticalAlign: -2, marginRight: 6 }} />
                        Marketplace
                    </h3>

                    {listing && listing.active ? (
                        <>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Price</span>
                                <span className="chain-info-value">{formatPriceXrge(listing.price)} XRGE</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Status</span>
                                <span className="chain-info-value">
                                    {listing.escrowed
                                        ? (listing.seller === walletKeys?.publicKey ? 'Your listing' : `Listed by ${sellerAddr || '…'}`)
                                        : 'Awaiting escrow'}
                                </span>
                            </div>
                            {listing.escrowed && listing.seller !== walletKeys?.publicKey && (
                                <button className="btn btn-primary" style={{ width: '100%', padding: '12px 20px', marginTop: 12 }}
                                    onClick={handleBuy} disabled={marketBusy || !canSignContracts}>
                                    {marketBusy
                                        ? <><Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> Working…</>
                                        : <>Buy for {formatPriceXrge(listing.price)} XRGE</>}
                                </button>
                            )}
                            {listing.seller === walletKeys?.publicKey && (
                                <button className="btn btn-secondary" style={{ width: '100%', padding: '12px 20px', marginTop: 12 }}
                                    onClick={handleCancelListing} disabled={marketBusy || !canSignContracts}>
                                    {marketBusy ? 'Working…' : 'Cancel listing'}
                                </button>
                            )}
                        </>
                    ) : isOwner ? (
                        <>
                            <p className="text-sm text-muted" style={{ marginBottom: 12 }}>
                                List this NFT for sale. It's held in escrow by the marketplace until sold or cancelled;
                                on sale the collection's royalty is paid to its recipient automatically.
                            </p>
                            <div style={{ display: 'flex', gap: 8 }}>
                                <input className="form-input" type="number" min="0" step="0.01"
                                    placeholder="Price in XRGE" value={listPrice}
                                    onChange={e => setListPrice(e.target.value)} style={{ flex: 1 }} />
                                <button className="btn btn-primary" onClick={handleList}
                                    disabled={marketBusy || !canSignContracts || !listPrice}>
                                    {marketBusy ? 'Listing…' : 'List for sale'}
                                </button>
                            </div>
                        </>
                    ) : (
                        <p className="text-sm text-muted">Not listed for sale.</p>
                    )}

                    {!canSignContracts && (isOwner || (listing && listing.active)) && (
                        <p className="text-xs text-muted" style={{ marginTop: 8 }}>
                            Connect a wallet to buy or sell.
                        </p>
                    )}
                    {marketMsg && (
                        <p className="text-xs" style={{
                            marginTop: 8, textAlign: 'center',
                            color: marketOk ? '#16a34a' : '#dc2626',
                        }}>
                            {marketMsg}
                        </p>
                    )}
                </div>
            )}

            {/* Sales history (from marketplace contract events) */}
            {marketAddr && sales.length > 0 && (() => {
                const stats = saleStats(sales);
                const short = (k?: string) => (k ? `${k.slice(0, 6)}…${k.slice(-4)}` : '');
                return (
                    <div className="section anime-stagger-item">
                        <h3 style={{ marginBottom: 12 }}>Sales History</h3>
                        <div className="chain-info" style={{ marginBottom: 12 }}>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Sales</span>
                                <span className="chain-info-value">{stats.count}</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Volume</span>
                                <span className="chain-info-value">{formatPriceXrge(stats.volumeQuanta)} XRGE</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Last sale</span>
                                <span className="chain-info-value">
                                    {stats.lastPriceQuanta != null ? `${formatPriceXrge(stats.lastPriceQuanta)} XRGE` : '—'}
                                </span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Royalties paid</span>
                                <span className="chain-info-value">{formatPriceXrge(stats.royaltiesQuanta)} XRGE</span>
                            </div>
                        </div>
                        {sales.length >= 2 && (() => {
                            const pts = [...sales].reverse().map((s) => s.priceQuanta); // oldest → newest
                            const max = Math.max(...pts), min = Math.min(...pts), range = max - min || 1;
                            const W = 280, H = 56, pad = 4;
                            const step = (W - pad * 2) / (pts.length - 1);
                            const coords = pts.map((p, i) => [pad + i * step, pad + (H - pad * 2) * (1 - (p - min) / range)] as const);
                            return (
                                <div style={{ marginBottom: 12 }}>
                                    <svg width="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ maxWidth: W, display: 'block' }}>
                                        <polyline points={coords.map(([x, y]) => `${x},${y}`).join(' ')} fill="none" stroke="#8b5cf6" strokeWidth="2" vectorEffect="non-scaling-stroke" />
                                        {coords.map(([x, y], i) => <circle key={i} cx={x} cy={y} r="2.5" fill="#8b5cf6" />)}
                                    </svg>
                                    <div className="text-xs text-muted">Price history · {pts.length} sales</div>
                                </div>
                            );
                        })()}
                        <div className="chain-info">
                            {sales.map((s) => (
                                <div key={s.txHash} className="chain-info-row" style={{ alignItems: 'flex-start' }}>
                                    <span className="chain-info-label">
                                        {s.at ? new Date(s.at).toLocaleDateString() : `block ${s.blockHeight}`}
                                    </span>
                                    <span className="chain-info-value" style={{ textAlign: 'right' }}>
                                        <strong>{formatPriceXrge(s.priceQuanta)} XRGE</strong>
                                        <div className="text-xs text-muted">
                                            {s.buyer ? `buyer ${short(s.buyer)}` : ''}
                                            {s.seller ? ` · seller ${short(s.seller)}` : ''}
                                        </div>
                                    </span>
                                </div>
                            ))}
                        </div>
                    </div>
                );
            })()}

            {/* Comments */}
            <div className="section anime-stagger-item" id="comments">
                <h3 style={{ marginBottom: 16 }}>
                    <MessageCircle size={16} style={{ verticalAlign: -2, marginRight: 6 }} />
                    Comments ({stats.commentCount})
                </h3>

                {walletKeys && (
                    <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
                        <input
                            className="form-input"
                            placeholder="Write a comment..."
                            value={commentBody}
                            onChange={e => setCommentBody(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') handleComment(); }}
                            style={{ flex: 1 }}
                            maxLength={2000}
                        />
                        <button className="btn btn-primary" onClick={handleComment} disabled={commentLoading || !commentBody.trim()}>
                            {commentLoading ? <Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Send size={14} />}
                        </button>
                    </div>
                )}

                {commentError && (
                    <p className="text-xs" role="alert" style={{ color: '#dc2626', marginBottom: 12 }}>{commentError}</p>
                )}
                {comments.length === 0 ? (
                    <p className="text-sm text-muted">No comments yet. Be the first!</p>
                ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                        {comments.map(c => (
                            <div key={c.id} style={{
                                padding: '10px 14px', borderRadius: 'var(--radius)',
                                border: '1px solid var(--border)', background: 'var(--bg-secondary)',
                            }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                                    <span className="text-xs" style={{ fontFamily: 'monospace', opacity: 0.7 }}>
                                        {c.wallet_pubkey.slice(0, 8)}...{c.wallet_pubkey.slice(-6)}
                                    </span>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <span className="text-xs text-muted">{new Date(c.timestamp).toLocaleDateString()}</span>
                                        {walletKeys && c.wallet_pubkey === walletKeys.publicKey && (
                                            <button
                                                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, color: '#dc2626' }}
                                                onClick={() => handleDeleteComment(c.id)}
                                                title="Delete comment"
                                            >
                                                <Trash2 size={12} />
                                            </button>
                                        )}
                                    </div>
                                </div>
                                <p className="text-sm" style={{ margin: 0 }}>{c.body}</p>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {/* More songs */}
            {relatedTracks.length > 0 && (
                <div className="section anime-stagger-item">
                    <h3 style={{ marginBottom: 8 }}>More by {track.artist}</h3>
                    {relatedTracks.map(t => <TrackRow key={t.id} track={t} queue={playableTracks} />)}
                </div>
            )}

            <details className="song-details">
                <summary>Song details, token and ownership <ChevronDown size={18} /></summary>
                {/* Traits */}
                {(() => {
                    const traits = trackTraits(track);
                    if (traits.length === 0) return null;
                    return (
                        <div className="section" style={{ marginTop: 32 }}>
                            <h3 style={{ marginBottom: 16 }}>
                                <Tag size={16} style={{ verticalAlign: -2, marginRight: 6 }} />
                                Traits
                            </h3>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 10 }}>
                                {traits.map(t => (
                                    <div key={t.label} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px', background: 'var(--surface)' }}>
                                        <div className="text-xs text-muted" style={{ textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 4 }}>{t.label}</div>
                                        <div style={{ fontWeight: 600, fontSize: '0.9rem', wordBreak: 'break-word' }}>{t.value}</div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    );
                })()}

                {/* On-Chain Details */}
                <div className="section" style={{ marginTop: 32 }}>
                    <h3 style={{ marginBottom: 16 }}>
                        <Shield size={16} style={{ verticalAlign: -2, marginRight: 6 }} />
                        On-Chain Details
                    </h3>
                    <div className="chain-info">
                        {track.collectionId && (
                            <div className="chain-info-row">
                                <span className="chain-info-label">Collection</span>
                                <span className="chain-info-value">
                                    <a href={explorerUrl('collection', track.collectionId)}
                                       target="_blank" rel="noopener noreferrer"
                                       style={{ color: 'inherit', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                        {track.collectionId}
                                        <ExternalLink size={10} style={{ opacity: 0.5 }} />
                                    </a>
                                </span>
                            </div>
                        )}
                        {track.tokenId && (
                            <div className="chain-info-row">
                                <span className="chain-info-label">Token ID</span>
                                <span className="chain-info-value">{track.tokenId}</span>
                            </div>
                        )}
                        {track.owner && (
                            <div className="chain-info-row">
                                <span className="chain-info-label">NFT Owner</span>
                                <span className="chain-info-value">
                                    <a href={explorerUrl('address', track.owner)}
                                       target="_blank" rel="noopener noreferrer"
                                       style={{ color: 'inherit', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                        {track.owner.length > 24 ? `${track.owner.slice(0, 10)}…${track.owner.slice(-8)}` : track.owner}
                                        <ExternalLink size={10} style={{ opacity: 0.5 }} />
                                    </a>
                                </span>
                            </div>
                        )}
                        {track.mintDate && (
                            <div className="chain-info-row">
                                <span className="chain-info-label">Mint Date</span>
                                <span className="chain-info-value">{track.mintDate}</span>
                            </div>
                        )}
                    </div>
                </div>

                {/* Tokenomics */}
                {track.tokenSymbol && (
                    <div className="section">
                        <h3 style={{ marginBottom: 16 }}>
                            <Coins size={16} style={{ verticalAlign: -2, marginRight: 6 }} />
                            Song Tokenomics
                        </h3>
                        <div className="chain-info">
                            <div className="chain-info-row">
                                <span className="chain-info-label">Song Token</span>
                                <span className="chain-info-value">{track.tokenSymbol}</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Total Supply</span>
                                <span className="chain-info-value">{(track.tokenSupply || 0).toLocaleString()}</span>
                            </div>
                            {track.freeStream ? (
                                <div className="chain-info-row">
                                    <span className="chain-info-label">Streaming</span>
                                    <span className="chain-info-value" style={{ color: '#16a34a', fontWeight: 600 }}>
                                        Free · unlimited
                                    </span>
                                </div>
                            ) : track.playGateThreshold && track.playGateThreshold > 0 ? (
                                <div className="chain-info-row">
                                    <span className="chain-info-label">
                                        <Lock size={12} style={{ verticalAlign: -1, marginRight: 4 }} />
                                        Play Gate
                                    </span>
                                    <span className="chain-info-value">
                                        Hold {track.playGateThreshold} {track.tokenSymbol} for unlimited
                                    </span>
                                </div>
                            ) : null}
                            {track.premiumThreshold && track.premiumThreshold > 0 && (
                                <div className="chain-info-row">
                                    <span className="chain-info-label">Premium Access</span>
                                    <span className="chain-info-value">
                                        Hold {track.premiumThreshold} {track.tokenSymbol} for stems & exclusives
                                    </span>
                                </div>
                            )}
                        </div>

                        {/* Royalty Split Visual */}
                        {track.royaltySplit && (
                            <div style={{ marginTop: 16 }}>
                                <div className="text-xs font-semibold" style={{ marginBottom: 8 }}>Royalty Split</div>
                                <div className="split-bar" style={{ marginBottom: 8 }}>
                                    <div style={{ width: `${track.royaltySplit.artist}%`, background: 'var(--accent)' }} />
                                    <div style={{ width: `${track.royaltySplit.tokenHolders}%`, background: '#8b5cf6' }} />
                                    <div style={{ width: `${track.royaltySplit.collaborators}%`, background: '#06b6d4' }} />
                                    <div style={{ width: `${track.royaltySplit.platform}%`, background: '#64748b' }} />
                                </div>
                                <div className="split-legend">
                                    <span><span className="split-dot" style={{ background: 'var(--accent)' }} /> Artist {track.royaltySplit.artist}%</span>
                                    <span><span className="split-dot" style={{ background: '#8b5cf6' }} /> Holders {track.royaltySplit.tokenHolders}%</span>
                                    <span><span className="split-dot" style={{ background: '#06b6d4' }} /> Collabs {track.royaltySplit.collaborators}%</span>
                                    <span><span className="split-dot" style={{ background: '#64748b' }} /> Platform {track.royaltySplit.platform}%</span>
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {/* Collaborator royalty splits */}
                {track.royaltyPayees && track.royaltyPayees.length > 0 && (
                    <div className="section" style={{ marginTop: 32 }}>
                        <h3 style={{ marginBottom: 8 }}>
                            <Coins size={16} style={{ verticalAlign: -2, marginRight: 6 }} />
                            Collaborator royalty splits
                        </h3>
                        <p className="text-sm text-muted" style={{ marginBottom: 16 }}>
                            Every royalty payout is shared among these collaborators.
                        </p>
                        <div className="chain-info" style={{ marginBottom: 16 }}>
                            {track.royaltyPayees.map((p, i) => (
                                <div className="chain-info-row" key={i}>
                                    <span className="chain-info-label" style={{ fontFamily: 'monospace' }}>
                                        {p.name ? `${p.name} · ` : ''}{p.address.slice(0, 10)}…{p.address.slice(-6)}
                                    </span>
                                    <span className="chain-info-value">{p.pct}%</span>
                                </div>
                            ))}
                        </div>

                        {isCreator && (
                            <div style={{
                                padding: 16, border: '1px solid var(--border)',
                                borderRadius: 'var(--radius)', background: 'var(--surface)',
                            }}>
                                <p style={{ margin: '0 0 4px', fontWeight: 600 }}>Distribute royalties</p>
                                <p className="text-sm text-muted" style={{ margin: '0 0 12px', fontSize: '0.72rem' }}>
                                    Enter the total XRGE royalty you've received for this track. It will be split
                                    pro-rata and sent to each collaborator from your wallet.
                                </p>
                                <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                                    <input
                                        className="form-input"
                                        type="number"
                                        min="0"
                                        placeholder="Total XRGE to distribute"
                                        value={distributeAmount}
                                        onChange={e => setDistributeAmount(e.target.value)}
                                        style={{ flex: 1 }}
                                    />
                                    <button
                                        className="btn btn-primary"
                                        onClick={handleDistribute}
                                        disabled={distributeLoading || !(parseFloat(distributeAmount) > 0)}
                                    >
                                        {distributeLoading ? <Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Send size={14} />}
                                        Distribute
                                    </button>
                                </div>
                                {(() => {
                                    const total = parseFloat(distributeAmount);
                                    if (isNaN(total) || total <= 0) return null;
                                    return (
                                        <div style={{ marginTop: 10 }}>
                                            {track.royaltyPayees!.map((p, i) => (
                                                <div key={i} className="text-xs text-muted" style={{ display: 'flex', justifyContent: 'space-between' }}>
                                                    <span>{p.name || `${p.address.slice(0, 10)}…`}</span>
                                                    <span>{Math.floor((total * p.pct) / 100)} XRGE</span>
                                                </div>
                                            ))}
                                        </div>
                                    );
                                })()}
                                {distributeResult && (
                                    <p style={{
                                        margin: '12px 0 0', fontSize: '0.8rem', fontWeight: 500,
                                        color: distributeResult.startsWith('Distributed') ? '#16a34a' : '#dc2626',
                                    }}>
                                        {distributeResult}
                                    </p>
                                )}
                            </div>
                        )}
                    </div>
                )}
            </details>
        </div>
    );
}
