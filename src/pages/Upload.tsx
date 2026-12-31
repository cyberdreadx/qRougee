import { Term } from '../components/Onboarding';
import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
    Upload as UploadIcon, Music, CheckCircle, Loader, AlertCircle,
    ChevronRight, ChevronLeft, Coins, Settings, Send, FileText, Trash2, Clock
} from 'lucide-react';
import { useWallet } from '../hooks/useWallet';
import { useRougeChain } from '../hooks/useRougeChain';
import { pinFolder, pinJson, getUploadAuth } from '../utils/pinata';
import { type RoyaltySplit, type RoyaltyPayee, GENRES, formatDuration } from '../data/mockData';
import { deploySplitter } from '../utils/royaltySplitter';
import { getApiBase, getNetwork } from '../config/network';
import { analyzeAudio } from '../utils/audioAnalysis';
import WaveformPreview from '../components/WaveformPreview';
import { useNftTracks } from '../hooks/useNftTracks';
import * as ext from '../utils/extensionSigner';
import { lockedEditionActive, coverToLockedImage, sha256Hex, collectibleArtAttributes, LOCKED_DEFAULT_MAX_SUPPLY, LOCKED_IMAGE_MAX_BYTES } from '../utils/lockedEdition';
import { COLLECTIBLE_TYPE } from '../utils/artLock';
import { uploadCost, xrgeShort, FEE_COLLECTION, FEE_MINT, MIN_POOL_XRGE } from '../utils/uploadCost';

interface MintForm {
    title: string;
    artist: string;
    genre: string;
    ticker: string;
    description: string;
    collaborators: string;
    tokenSupply: number;
    royaltySplit: RoyaltySplit;
    /** Secondary-sale royalty as a percent (distinct from the primary revenue split). */
    secondaryRoyaltyPct: number;
    royaltyPayees: RoyaltyPayee[];
    freeStream: boolean;
    playGateThreshold: number;
    premiumThreshold: number;
    poolPct: number;
    poolXrge: number;
    collectibleEnabled: boolean;
    collectibleMaxSupply: number;
    collectibleMintPrice: number;
    collectibleTokenGate: boolean;
    collectibleDiscountPct: number;
}

interface Draft {
    id: string;
    form: MintForm;
    step: number;
    audioFileName?: string;
    coverFileName?: string;
    /** base64 data URL of the cover so resuming a draft keeps the uploaded artwork */
    coverDataUrl?: string;
    updatedAt: number;
}

const DRAFTS_KEY = 'qrougee_drafts';
/** Highest secondary-sale royalty a creator can set (percent). */
const MAX_ROYALTY_PCT = 25;

function loadDrafts(): Draft[] {
    try {
        return JSON.parse(localStorage.getItem(DRAFTS_KEY) || '[]');
    } catch { return []; }
}

function saveDrafts(drafts: Draft[]) {
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
}

function deleteDraft(id: string) {
    saveDrafts(loadDrafts().filter(d => d.id !== id));
}

/** Read a File as a base64 data URL (used to keep a draft's cover image across save/resume). */
function fileToDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(r.error);
        r.readAsDataURL(file);
    });
}

/** Rebuild a File from a stored base64 data URL. */
function dataUrlToFile(dataUrl: string, name: string): File {
    const [head, b64] = dataUrl.split(',');
    const mime = /data:(.*?);base64/.exec(head)?.[1] || 'image/png';
    const bin = atob(b64 || '');
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new File([arr], name, { type: mime });
}

// Skip persisting a cover too big for localStorage (~5MB quota); keep just the filename.
const MAX_COVER_DATAURL = 2_000_000;

const STEPS = ['Upload', 'Mint NFT', 'Tokenomics', 'Collectible', 'Publish'];

const DEFAULT_FORM: MintForm = {
    title: '',
    artist: '',
    genre: '',
    ticker: '',
    description: '',
    collaborators: '',
    tokenSupply: 1_000_000,
    royaltySplit: { artist: 60, tokenHolders: 25, collaborators: 10, platform: 5 },
    secondaryRoyaltyPct: 10,
    royaltyPayees: [],
    freeStream: false,
    playGateThreshold: 50,
    premiumThreshold: 250,
    poolPct: 10,
    poolXrge: 500,
    collectibleEnabled: false,
    collectibleMaxSupply: 0,
    collectibleMintPrice: 10,
    collectibleTokenGate: true,
    collectibleDiscountPct: 100,
};

export default function UploadPage() {
    const { isConnected, connect, balance, walletKeys, isExtensionWallet, address } = useWallet();
    const rc = useRougeChain();
    const [step, setStep] = useState(0);
    const [form, setForm] = useState<MintForm>({ ...DEFAULT_FORM });
    const [coverFile, setCoverFile] = useState<File | null>(null);
    // Does this network enforce native locked editions (LOCKED_EDITION)?
    const [nativeLock, setNativeLock] = useState(false);
    useEffect(() => { lockedEditionActive(rc).then(setNativeLock); }, [rc]);
    // The exact on-chain image the creator will sign, shown before minting.
    const [lockedPreview, setLockedPreview] = useState<{ uri: string; bytes: number } | null>(null);
    const [lockedPreviewError, setLockedPreviewError] = useState<string | null>(null);
    useEffect(() => {
        let cancelled = false;
        if (!nativeLock || !coverFile || !form.collectibleEnabled) { setLockedPreview(null); setLockedPreviewError(null); return; }
        coverToLockedImage(coverFile)
            .then(uri => { if (!cancelled) { setLockedPreview({ uri, bytes: new TextEncoder().encode(uri).length }); setLockedPreviewError(null); } })
            .catch(e => { if (!cancelled) { setLockedPreview(null); setLockedPreviewError(e instanceof Error ? e.message : String(e)); } });
        return () => { cancelled = true; };
    }, [nativeLock, coverFile, form.collectibleEnabled]);
    // base64 mirror of the cover, kept so a saved/auto-saved draft retains the artwork
    const [coverDataUrl, setCoverDataUrl] = useState<string>('');
    const [audioFile, setAudioFile] = useState<File | null>(null);
    const [audioDuration, setAudioDuration] = useState(0);
    const [audioPeaks, setAudioPeaks] = useState<number[]>([]);
    const [preview, setPreview] = useState<{ start: number; end: number } | null>(null);
    const [audioHash, setAudioHash] = useState('');
    const [analyzing, setAnalyzing] = useState(false);

    // Duplicate-master guard: if this exact audio was already minted, surface the
    // existing track so the user can't re-mint someone else's (or their own) master.
    const { allTracksUnfiltered } = useNftTracks();
    const duplicate = useMemo(
        () => (audioHash ? allTracksUnfiltered.find((t) => t.audioHash && t.audioHash === audioHash) : undefined),
        [audioHash, allTracksUnfiltered],
    );
    const [isMinting, setIsMinting] = useState(false);
    const [mintSuccess, setMintSuccess] = useState(false);
    const [mintError, setMintError] = useState<string | null>(null);
    // The error box sits at the top of a long page; bring it into view when it
    // appears so a failed mint isn't silently off-screen.
    const mintErrorRef = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
        if (mintError) mintErrorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, [mintError]);
    const [mintResult, setMintResult] = useState<{
        collectionId?: string;
        tokenId?: string;
        tokenSymbol?: string;
        collectibleColId?: string;
        collectibleError?: string | null;
    }>({});
    const [mintStep, setMintStep] = useState('');

    // ── Drafts ────────────────────────────────────────────────────
    const [drafts, setDrafts] = useState<Draft[]>(loadDrafts);
    const [activeDraftId, setActiveDraftId] = useState<string | null>(null);
    const [showDrafts, setShowDrafts] = useState(false);
    const [draftSaved, setDraftSaved] = useState(false);

    const refreshDrafts = useCallback(() => setDrafts(loadDrafts()), []);

    const saveDraft = useCallback(() => {
        if (!form.title && !form.artist) return;
        const id = activeDraftId || `draft_${Date.now()}`;
        const draft: Draft = {
            id,
            form,
            step,
            audioFileName: audioFile?.name,
            coverFileName: coverFile?.name,
            coverDataUrl: coverDataUrl && coverDataUrl.length < MAX_COVER_DATAURL ? coverDataUrl : undefined,
            updatedAt: Date.now(),
        };
        const existing = loadDrafts().filter(d => d.id !== id);
        existing.unshift(draft);
        saveDrafts(existing);
        setActiveDraftId(id);
        refreshDrafts();
        setDraftSaved(true);
        setTimeout(() => setDraftSaved(false), 2000);
    }, [form, step, audioFile, coverFile, coverDataUrl, activeDraftId, refreshDrafts]);

    const loadDraft = useCallback((draft: Draft) => {
        setForm(draft.form);
        // Audio can't be persisted in a draft, so if this draft had one, drop the
        // user back to the first step to re-attach it (a track must have audio).
        setStep(draft.audioFileName ? 0 : draft.step);
        setActiveDraftId(draft.id);
        setShowDrafts(false);
        setMintSuccess(false);
        setMintError(draft.audioFileName ? `Re-attach your audio file (“${draft.audioFileName}”) — audio isn’t saved in drafts.` : null);
        // Restore the uploaded cover from the draft (audio is too large to persist, so it must
        // be re-selected — but at least the artwork survives a save/resume).
        if (draft.coverDataUrl) {
            try { setCoverFile(dataUrlToFile(draft.coverDataUrl, draft.coverFileName || 'cover.png')); }
            catch { setCoverFile(null); }
        } else {
            setCoverFile(null);
        }
        setAudioFile(null);
        setAudioDuration(0);
        setAudioPeaks([]);
        setPreview(null);
        setAudioHash('');
    }, []);

    const removeDraft = useCallback((id: string) => {
        deleteDraft(id);
        refreshDrafts();
        if (activeDraftId === id) setActiveDraftId(null);
    }, [activeDraftId, refreshDrafts]);

    // Auto-save every 10 seconds if the form has content
    useEffect(() => {
        if (!form.title && !form.artist) return;
        const timer = setTimeout(() => {
            const id = activeDraftId || `draft_${Date.now()}`;
            const draft: Draft = {
                id, form, step,
                audioFileName: audioFile?.name,
                coverFileName: coverFile?.name,
                coverDataUrl: coverDataUrl && coverDataUrl.length < MAX_COVER_DATAURL ? coverDataUrl : undefined,
                updatedAt: Date.now(),
            };
            const existing = loadDrafts().filter(d => d.id !== id);
            existing.unshift(draft);
            saveDrafts(existing);
            if (!activeDraftId) setActiveDraftId(id);
            refreshDrafts();
        }, 10_000);
        return () => clearTimeout(timer);
    }, [form, step, audioFile, coverFile, coverDataUrl, activeDraftId, refreshDrafts]);

    // Preview URLs (freed when file changes)
    const audioPreviewUrl = useMemo(() => {
        if (!audioFile) return '';
        return URL.createObjectURL(audioFile);
    }, [audioFile]);

    const coverPreviewUrl = useMemo(() => {
        if (!coverFile) return '';
        return URL.createObjectURL(coverFile);
    }, [coverFile]);

    // Keep a base64 copy of the cover in sync so draft save/resume retains it.
    useEffect(() => {
        let cancelled = false;
        if (!coverFile) { setCoverDataUrl(''); return; }
        fileToDataUrl(coverFile).then((d) => { if (!cancelled) setCoverDataUrl(d); }).catch(() => {});
        return () => { cancelled = true; };
    }, [coverFile]);

    const updateSplit = (key: keyof RoyaltySplit, value: number) => {
        setForm(prev => ({
            ...prev,
            royaltySplit: { ...prev.royaltySplit, [key]: value },
        }));
    };

    const splitTotal =
        form.royaltySplit.artist +
        form.royaltySplit.tokenHolders +
        form.royaltySplit.collaborators +
        form.royaltySplit.platform;

    // Real, payable collaborator splits (per-address).
    const addPayee = () =>
        setForm(prev => ({ ...prev, royaltyPayees: [...prev.royaltyPayees, { address: '', pct: 0 }] }));
    const updatePayee = (i: number, patch: Partial<RoyaltyPayee>) =>
        setForm(prev => ({
            ...prev,
            royaltyPayees: prev.royaltyPayees.map((p, idx) => (idx === i ? { ...p, ...patch } : p)),
        }));
    const removePayee = (i: number) =>
        setForm(prev => ({ ...prev, royaltyPayees: prev.royaltyPayees.filter((_, idx) => idx !== i) }));
    const payeesTotal = form.royaltyPayees.reduce((s, p) => s + (p.pct || 0), 0);
    const payeesValid =
        form.royaltyPayees.length === 0 ||
        (payeesTotal === 100 && form.royaltyPayees.every(p => p.address.trim() !== ''));

    const canProceed = () => {
        // A track must have audio — it's a music platform. Block advancing past
        // the first step without an audio file (and a title/artist).
        if (step === 0) return !!form.title && !!form.artist && !!audioFile && !duplicate;
        if (step === 2) return splitTotal === 100;
        return true;
    };

    const cost = uploadCost({
        poolXrge: form.poolXrge,
        splitter: form.royaltyPayees.some(p => p.address.trim() && p.pct > 0),
        collectible: form.collectibleEnabled,
    });
    const shownBalance = Number(balance.replace(/,/g, '')) || 0;
    const short = xrgeShort(shownBalance, cost.total);

    const handlePublish = async () => {
        if (!walletKeys) return;
        // Hard guard: never mint a track without playable audio. This also catches
        // restored drafts — a draft can't persist the File, so audioFile is null
        // after restore and the user must re-attach it.
        if (!audioFile) {
            setMintError('Add your audio file before minting — a track must have audio to be playable.');
            setStep(0);
            return;
        }
        if (duplicate) {
            setMintError(`This exact audio is already minted as "${duplicate.title}" by ${duplicate.artist}. Re-minting an existing master isn't allowed.`);
            return;
        }
        setIsMinting(true);
        setMintError(null);

        try {
            // Publishing is several paid transactions. Check there's enough for all
            // of them first, so nobody pays for half a song.
            setMintStep('Checking your balance...');
            let have: number;
            try {
                have = (await rc.getBalance(walletKeys.publicKey)).balance;
            } catch {
                throw new Error("Couldn't check your balance, so nothing was sent. Try again in a moment.");
            }
            const missing = xrgeShort(have, cost.total);
            if (missing > 0) {
                throw new Error(
                    `Publishing this song takes ${cost.total.toLocaleString()} XRGE and you have ${have.toLocaleString('en-US', { maximumFractionDigits: 2 })}. ` +
                    `You need ${missing.toLocaleString()} more. Nothing was sent.`,
                );
            }

            const tokenSymbol = (form.ticker || form.title)
                .replace(/[^a-zA-Z0-9]/g, '')
                .toUpperCase()
                .slice(0, 10) || 'TRACK';

            const baseCollectionSym = form.title
                .replace(/[^a-zA-Z0-9]/g, '')
                .toUpperCase()
                .slice(0, 5) || 'TRACK';
            const collectionSymbol = `${baseCollectionSym}NFT`;

            // Step 1: Upload audio + cover to IPFS as a folder
            setMintStep('Uploading assets to IPFS...');
            const pinataTags = {
                artist: form.artist,
                genre: form.genre || 'Unknown',
                type: 'track-assets',
                // Short rouge1 address, not the ~3,900-char ML-DSA pubkey (Pinata caps tag
                // values at 250 chars). sanitizeKeyvalues in pinata.ts is the backstop.
                wallet: address || '',
                symbol: tokenSymbol,
            };

            const folderFiles: { path: string; file: File }[] = [];
            if (audioFile) {
                const ext = audioFile.name.split('.').pop() || 'mp3';
                folderFiles.push({ path: `audio.${ext}`, file: audioFile });
            }
            if (coverFile) {
                const ext = coverFile.name.split('.').pop() || 'png';
                folderFiles.push({ path: `cover.${ext}`, file: coverFile });
            }

            let audioIpfsUrl = '';
            let coverIpfsUrl = '';
            let coverIpfsUri = '';

            // Short-lived, pin-only upload key from the site's server (one
            // wallet signature); the master Pinata key never reaches the browser.
            setMintStep('Authorizing upload... Sign in your wallet.');
            const pinAuth = await getUploadAuth({ publicKey: walletKeys.publicKey, walletKeys, isExtension: isExtensionWallet });
            setMintStep('Uploading assets to IPFS...');

            if (folderFiles.length > 0) {
                const folder = await pinFolder(
                    `${form.artist} — ${form.title}`,
                    folderFiles,
                    pinataTags,
                    pinAuth,
                );
                if (audioFile) {
                    const ext = audioFile.name.split('.').pop() || 'mp3';
                    audioIpfsUrl = folder.fileUrl(`audio.${ext}`);
                }
                if (coverFile) {
                    const ext = coverFile.name.split('.').pop() || 'png';
                    coverIpfsUrl = folder.fileUrl(`cover.${ext}`);
                    coverIpfsUri = folder.ipfsUri(`cover.${ext}`);
                }
            }

            // Step 2: Pin NFT metadata JSON to IPFS
            setMintStep('Pinning metadata to IPFS...');
            const metadata: Record<string, unknown> = {
                name: form.title,
                artist: form.artist,
                genre: form.genre,
                duration: audioDuration || undefined,
                ...(audioPeaks.length > 0 ? { waveform: audioPeaks } : {}),
                ...(preview ? { previewStart: preview.start, previewEnd: preview.end } : {}),
                ...(audioHash ? { audioHash } : {}),
                description: form.description,
                collaborators: form.collaborators,
                image: coverIpfsUrl,
                animation_url: audioIpfsUrl,
                audioUrl: audioIpfsUrl,
                coverUrl: coverIpfsUrl,
                tokenSymbol,
                tokenSupply: form.tokenSupply,
                royaltySplit: form.royaltySplit,
                ...(form.royaltyPayees.length > 0
                    ? { royaltyPayees: form.royaltyPayees.map(p => ({ address: p.address.trim(), name: p.name?.trim() || undefined, pct: p.pct })) }
                    : {}),
                playGateThreshold: form.freeStream ? 0 : form.playGateThreshold,
                premiumThreshold: form.premiumThreshold,
                freeStream: form.freeStream,
            };
            const metadataPin = await pinJson(
                metadata,
                `${form.artist} — ${form.title} (metadata)`,
                { ...pinataTags, type: 'track-metadata' },
                pinAuth,
            );

            // Step 2b: If collaborators are set, deploy an on-chain royalty splitter
            // and use its contract address as the collection's royaltyRecipient, so
            // every secondary-sale royalty fans to collaborators automatically. A
            // collection's recipient can't be changed after creation, so if the
            // deploy fails we stop here instead of quietly sending every royalty
            // to the creator (collaborators would never see a cent).
            let royaltyRecipient: string | undefined;
            const splitPayees = form.royaltyPayees
                .filter((p) => p.address.trim() && p.pct > 0)
                .map((p) => ({ address: p.address.trim(), weight: p.pct }));
            if (splitPayees.length > 0) {
                setMintStep('Deploying royalty splitter contract (10 XRGE)... Sign in your wallet.');
                try {
                    const { address: splitterAddr } = await deploySplitter(
                        rc,
                        { publicKey: walletKeys.publicKey, walletKeys, isExtension: isExtensionWallet },
                        splitPayees,
                    );
                    royaltyRecipient = splitterAddr;
                } catch (splitErr) {
                    throw new Error(
                        `Couldn't deploy the royalty splitter for your collaborators (${splitErr instanceof Error ? splitErr.message : String(splitErr)}). ` +
                        'Nothing was minted. Try again, or remove the collaborator splits to mint without them.',
                    );
                }
            }

            // Secondary-sale royalty (bps). This is the resale royalty, NOT the
            // primary revenue split — keep it in the industry 5–10% range.
            // Same 0–25% cap as the form, enforced here too (a restored draft or edited
            // storage could otherwise carry up to 100%).
            const secondaryRoyaltyBps = Math.round(Math.min(MAX_ROYALTY_PCT, Math.max(0, Number(form.secondaryRoyaltyPct) || 0)) * 100);

            // Step 3: Create NFT Collection on-chain
            setMintStep('Creating master NFT collection...');
            const collectionOpts = {
                symbol: collectionSymbol,
                name: `${form.title} — ${form.artist}`,
                maxSupply: 1,
                royaltyBps: secondaryRoyaltyBps,
                royaltyRecipient,
                description: form.description || `Track: ${form.title} by ${form.artist}`,
                image: coverIpfsUrl || undefined,
            };
            const createResult = isExtensionWallet
                ? await ext.nftCreateCollection(walletKeys.publicKey, collectionOpts)
                : await rc.nft.createCollection(walletKeys, collectionOpts);

            if (!createResult.success) {
                throw new Error(createResult.error || 'Failed to create collection');
            }

            const collectionId =
                (createResult.data as { collection_id?: string })?.collection_id || collectionSymbol;

            // Step 4: Wait for collection to be mined, then mint
            setMintStep('Waiting for collection to confirm...');
            await rc.nft.waitForCollection(collectionId, { timeoutMs: 30_000, pollMs: 1_000 });

            setMintStep('Minting master NFT...');
            const mintOpts = {
                collectionId,
                name: form.title,
                metadataUri: metadataPin.url,
                attributes: metadata,
            };
            const mintRes = isExtensionWallet
                ? await ext.nftMint(walletKeys.publicKey, mintOpts)
                : await rc.nft.mint(walletKeys, mintOpts);

            if (!mintRes.success) {
                throw new Error(mintRes.error || 'Failed to mint token');
            }

            // Step 5: Create the song token (fractionalization)
            setMintStep('Creating song token...');
            const tokenOpts = {
                name: `${form.title} Token`,
                symbol: tokenSymbol,
                totalSupply: form.tokenSupply,
                image: coverIpfsUrl || undefined,
            };
            const tokenResult = isExtensionWallet
                ? await ext.createToken(walletKeys.publicKey, tokenOpts)
                : await rc.createToken(walletKeys, tokenOpts);

            if (!tokenResult.success) {
                throw new Error(tokenResult.error || 'Failed to create song token');
            }

            // Wait for the token to be mined before creating the pool
            setMintStep('Waiting for token to confirm...');
            {
                const deadline = Date.now() + 30_000;
                let confirmed = false;
                while (Date.now() < deadline) {
                    try {
                        const r = await fetch(`${getApiBase()}/token/${encodeURIComponent(tokenSymbol)}/metadata`);
                        if (r.ok) { confirmed = true; break; }
                    } catch { /* not mined yet */ }
                    await new Promise(r => setTimeout(r, 1_500));
                }
                if (!confirmed) {
                    console.warn('Token not confirmed after 30s — trying pool creation anyway');
                }
            }

            // Step 6: Create DEX liquidity pool so the token is immediately tradeable
            setMintStep('Creating liquidity pool...');
            try {
                const poolTokens = Math.floor(form.tokenSupply * (form.poolPct / 100));
                const poolXrge = cost.pool;
                const poolOpts = { tokenA: 'XRGE', tokenB: tokenSymbol, amountA: poolXrge, amountB: poolTokens };
                if (isExtensionWallet) {
                    await ext.dexCreatePool(walletKeys.publicKey, poolOpts);
                } else {
                    await rc.dex.createPool(walletKeys, poolOpts);
                }
            } catch (poolErr) {
                console.warn('Pool creation failed:', poolErr);
                setMintStep('Token created! Pool will need to be created manually from the Trade page.');
                await new Promise(r => setTimeout(r, 2000));
            }

            // Step 7: Create collectible album cover collection (if enabled)
            let collectibleColId: string | undefined;
            let collectibleError: string | null = null;
            if (form.collectibleEnabled) {
                setMintStep('Creating collectible collection...');
                try {
                    const colSymbol = `${baseCollectionSym}COL`;
                    // Native locked edition where the node supports it: the node
                    // itself copies this cover into every mint, so nobody can mint
                    // other art into the collection from any app. It needs the art
                    // inline (≤32 KB) and an edition size. Elsewhere (mainnet for
                    // now) the app-side art lock in artLock.ts applies.
                    const locked = !!coverFile && await lockedEditionActive(rc);
                    const lockedImage = locked ? (lockedPreview?.uri ?? await coverToLockedImage(coverFile!)) : undefined;
                    const originalSha256 = locked ? await sha256Hex(coverFile!) : undefined;
                    const colOpts = {
                        symbol: colSymbol,
                        name: `${form.title} — Collectible`,
                        maxSupply: form.collectibleMaxSupply > 0
                            ? form.collectibleMaxSupply
                            : locked ? LOCKED_DEFAULT_MAX_SUPPLY : undefined,
                        royaltyBps: secondaryRoyaltyBps,
                        royaltyRecipient,
                        description: `Collectible album cover for "${form.title}" by ${form.artist}`,
                        image: lockedImage ?? (coverIpfsUrl || undefined),
                        ...(locked ? {
                            lockedArt: true,
                            // The on-chain image is the canonical art. The full-size
                            // cover stays on IPFS, committed by link + sha256 so it
                            // can't be swapped and anyone can verify it.
                            artAttributes: collectibleArtAttributes({
                                type: COLLECTIBLE_TYPE, track: form.title, artist: form.artist,
                                originalUri: coverIpfsUri || undefined, originalSha256, originalUrl: coverIpfsUrl || undefined,
                            }),
                        } : {}),
                        publicMint: true,
                        mintPrice: form.collectibleMintPrice,
                        tokenGateSymbol: form.collectibleTokenGate ? tokenSymbol : undefined,
                        tokenGateAmount: form.collectibleTokenGate ? 1 : undefined,
                        discountPct: form.collectibleTokenGate ? form.collectibleDiscountPct : undefined,
                    };
                    const colRes = isExtensionWallet
                        ? await ext.nftCreateCollection(walletKeys.publicKey, colOpts)
                        : await rc.nft.createCollection(walletKeys, colOpts);
                    // Check the result: a refused tx used to be reported as success.
                    if (!colRes.success) throw new Error(colRes.error || 'the node refused it');
                    collectibleColId = (colRes.data as { collection_id?: string })?.collection_id || colSymbol;
                } catch (colErr) {
                    console.warn('Collectible collection creation failed:', colErr);
                    collectibleError = `Your track is live, but the collectible edition wasn't created: ${colErr instanceof Error ? colErr.message : String(colErr)}`;
                }
            }

            setMintResult({ collectionId, tokenId: '1', tokenSymbol, collectibleColId, collectibleError });
            setIsMinting(false);
            setMintSuccess(true);
            if (activeDraftId) { removeDraft(activeDraftId); }
        } catch (err) {
            setIsMinting(false);
            setMintError(
                err instanceof Error
                    ? err.message
                    : 'Transaction failed — check your balance and try again'
            );
        }
    };

    // ── Not connected ──────────────────────────────────────────────
    if (!isConnected) {
        return (
            <div className="page-container">
                <div className="empty-state" style={{ paddingTop: 120 }}>
                    <UploadIcon />
                    <h3>Connect your wallet</h3>
                    <p style={{ marginBottom: 20 }}>
                        Connect to <Term k="mint" /> your tracks as <Term k="nft">NFTs</Term> on RougeChain and create <Term k="songToken">song tokens</Term>.
                    </p>
                    <button className="btn btn-primary" onClick={connect}>
                        Connect Wallet
                    </button>
                </div>
            </div>
        );
    }

    // ── Success ────────────────────────────────────────────────────
    if (mintSuccess) {
        return (
            <div className="page-container">
                <div className="mint-success">
                    <CheckCircle />
                    <h3>Track Published Successfully</h3>
                    <p style={{ marginBottom: 4 }}>
                        "{form.title}" by {form.artist} is now live on RougeChain.
                    </p>
                    <div className="chain-info" style={{ margin: '20px 0', textAlign: 'left' }}>
                        <div className="chain-info-row">
                            <span className="chain-info-label">Master NFT</span>
                            <span className="chain-info-value">{mintResult.collectionId} #{mintResult.tokenId}</span>
                        </div>
                        <div className="chain-info-row">
                            <span className="chain-info-label">Song Token</span>
                            <span className="chain-info-value">{mintResult.tokenSymbol} ({form.tokenSupply.toLocaleString()} supply)</span>
                        </div>
                        <div className="chain-info-row">
                            <span className="chain-info-label">Royalty Split</span>
                            <span className="chain-info-value">
                                {form.royaltySplit.artist}% artist · {form.royaltySplit.tokenHolders}% holders · {form.royaltySplit.collaborators}% collabs · {form.royaltySplit.platform}% platform
                            </span>
                        </div>
                        <div className="chain-info-row">
                            <span className="chain-info-label">Play Gate</span>
                            <span className="chain-info-value">Hold {form.playGateThreshold} {mintResult.tokenSymbol} for unlimited</span>
                        </div>
                        {mintResult.collectibleColId && (
                            <div className="chain-info-row">
                                <span className="chain-info-label">Collectible</span>
                                <span className="chain-info-value">{mintResult.collectibleColId}</span>
                            </div>
                        )}
                    </div>
                    {mintResult.collectibleError && (
                        <p role="alert" style={{ color: '#f87171', fontSize: '0.875rem', margin: '0 0 16px' }}>
                            {mintResult.collectibleError}
                        </p>
                    )}
                    <div style={{ display: 'flex', gap: 12, justifyContent: 'center' }}>
                        <button
                            className="btn btn-primary"
                            onClick={() => {
                                setMintSuccess(false);
                                setMintResult({});
                                setStep(0);
                                setForm({ ...DEFAULT_FORM });
                                setCoverFile(null);
                                setAudioFile(null);
                                setAudioDuration(0);
                                setAudioPeaks([]);
                                setPreview(null);
                                setAudioHash('');
                                setActiveDraftId(null);
                            }}
                        >
                            Mint Another
                        </button>
                        <Link to="/" className="btn btn-secondary">Go Home</Link>
                    </div>
                </div>
            </div>
        );
    }

    // ── Wizard ─────────────────────────────────────────────────────
    return (
        <div className="page-container">
            <h1 style={{ marginBottom: 8 }}>Mint a Track</h1>
            <p className="text-muted" style={{ marginBottom: 24 }}>
                Upload → Mint Master NFT → Configure Tokenomics → Publish · Balance: {balance} XRGE
                <br />
                Costs {cost.total.toLocaleString()} XRGE with your current settings ({cost.fees} in fees, {cost.pool.toLocaleString()} into your song's pool).
            </p>

            {/* Step Progress */}
            <div className="wizard-steps">
                {STEPS.map((label, i) => (
                    <div key={label} className={`wizard-step${i === step ? ' active' : ''}${i < step ? ' done' : ''}`}>
                        <div className="wizard-step-num">{i < step ? '✓' : i + 1}</div>
                        <span className="wizard-step-label">{label}</span>
                        {i < STEPS.length - 1 && <div className="wizard-step-line" />}
                    </div>
                ))}
            </div>

            {/* Drafts bar */}
            <div style={{
                display: 'flex', alignItems: 'center', gap: 8,
                marginBottom: 16, flexWrap: 'wrap',
            }}>
                {drafts.length > 0 && (
                    <button
                        className="btn btn-secondary"
                        style={{ fontSize: '0.8rem', padding: '6px 12px' }}
                        onClick={() => setShowDrafts(s => !s)}
                    >
                        <FileText size={14} />
                        Drafts ({drafts.length})
                    </button>
                )}
                {(form.title || form.artist) && (
                    <button
                        className="btn btn-secondary"
                        style={{ fontSize: '0.8rem', padding: '6px 12px' }}
                        onClick={saveDraft}
                    >
                        {draftSaved ? <><CheckCircle size={14} /> Saved</> : <><FileText size={14} /> Save Draft</>}
                    </button>
                )}
                {activeDraftId && (
                    <span className="text-xs text-muted" style={{ marginLeft: 4 }}>
                        Editing draft — auto-saves periodically
                    </span>
                )}
            </div>

            {showDrafts && drafts.length > 0 && (
                <div style={{
                    marginBottom: 24, border: '1px solid var(--border)',
                    borderRadius: 'var(--radius)', overflow: 'hidden',
                }}>
                    <div style={{
                        padding: '10px 16px', background: 'var(--bg-secondary)',
                        borderBottom: '1px solid var(--border)',
                        fontWeight: 600, fontSize: '0.85rem',
                        display: 'flex', alignItems: 'center', gap: 8,
                    }}>
                        <FileText size={14} />
                        Saved Drafts
                    </div>
                    {drafts.map(d => (
                        <div key={d.id} style={{
                            display: 'flex', alignItems: 'center', gap: 12,
                            padding: '12px 16px',
                            borderBottom: '1px solid var(--border)',
                        }}>
                            <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontWeight: 500, fontSize: '0.9rem' }}>
                                    {d.form.title || 'Untitled'} {d.form.artist ? `— ${d.form.artist}` : ''}
                                </div>
                                <div className="text-xs text-muted" style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
                                    <Clock size={10} />
                                    {new Date(d.updatedAt).toLocaleDateString()} {new Date(d.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                    <span style={{ margin: '0 4px' }}>·</span>
                                    Step {d.step + 1}/{STEPS.length}
                                    {d.audioFileName && <><span style={{ margin: '0 4px' }}>·</span>🎵 {d.audioFileName}</>}
                                </div>
                            </div>
                            <button
                                className="btn btn-primary"
                                style={{ fontSize: '0.75rem', padding: '4px 12px', whiteSpace: 'nowrap' }}
                                onClick={() => loadDraft(d)}
                            >
                                Resume
                            </button>
                            <button
                                className="btn btn-secondary"
                                style={{ fontSize: '0.75rem', padding: '4px 8px' }}
                                onClick={() => removeDraft(d.id)}
                                title="Delete draft"
                            >
                                <Trash2 size={12} />
                            </button>
                        </div>
                    ))}
                </div>
            )}

            {mintError && (
                <div className="mint-error" role="alert" ref={mintErrorRef} style={{
                    display: 'flex', alignItems: 'center', gap: 8,
                    padding: '12px 16px', marginBottom: 24,
                    background: 'rgba(220,38,38,0.1)', border: '1px solid rgba(220,38,38,0.3)',
                    borderRadius: 'var(--radius)', color: '#f87171', fontSize: '0.875rem',
                }}>
                    <AlertCircle size={16} />
                    {mintError}
                </div>
            )}

            <div style={{ maxWidth: 600 }}>
                {/* ── Step 0: Upload ─────────────────────────── */}
                {step === 0 && (
                    <>
                        <div className="form-group">
                            <label className="form-label">Audio File</label>
                            <div className="upload-area" onClick={() => document.getElementById('audio-upload')?.click()}>
                                <Music />
                                <p><strong>Click to upload</strong> or drag and drop</p>
                                <p className="text-xs text-muted" style={{ marginTop: 4 }}>
                                    {audioFile ? audioFile.name : 'MP3, WAV, FLAC up to 50MB'}
                                </p>
                            </div>
                            <input id="audio-upload" type="file" style={{ display: 'none' }}
                                onChange={e => {
                                    const file = e.target.files?.[0];
                                    if (!file) return;
                                    const ext = file.name.split('.').pop()?.toLowerCase() || '';
                                    const validExts = ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'wma', 'opus', 'webm'];
                                    if (!validExts.includes(ext) && !file.type.startsWith('audio/')) {
                                        alert('Please select an audio file (MP3, WAV, FLAC, AAC, M4A, OGG)');
                                        e.target.value = '';
                                        return;
                                    }
                                    setAudioFile(file);
                                    setAudioDuration(0);
                                    setAudioPeaks([]);
                                    setPreview(null);
                                    setAudioHash('');
                                    setAnalyzing(true);
                                    analyzeAudio(file)
                                        .then((a) => {
                                            setAudioDuration(a.duration);
                                            setAudioPeaks(a.peaks);
                                            setPreview({ start: a.previewStart, end: a.previewEnd });
                                            setAudioHash(a.audioHash);
                                        })
                                        .finally(() => setAnalyzing(false));
                                }} />
                            {audioFile && (
                                <div className="audio-preview" style={{ marginTop: 8 }}>
                                    <audio
                                        controls
                                        src={audioPreviewUrl}
                                        style={{ width: '100%', height: 40, borderRadius: 'var(--radius)' }}
                                    />
                                    {analyzing && (
                                        <p className="text-xs text-muted" style={{ marginTop: 6 }}>
                                            Analyzing audio — building waveform &amp; picking the hook…
                                        </p>
                                    )}
                                    {audioPeaks.length > 0 && (
                                        <div style={{ marginTop: 10 }}>
                                            <WaveformPreview
                                                peaks={audioPeaks}
                                                duration={audioDuration}
                                                previewStart={preview?.start}
                                                previewEnd={preview?.end}
                                            />
                                            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6 }}>
                                                <span className="text-xs text-muted">
                                                    Length {formatDuration(audioDuration)}
                                                </span>
                                                {preview && (
                                                    <span className="text-xs" style={{ color: 'var(--accent)' }}>
                                                        Hook {formatDuration(preview.start)}–{formatDuration(preview.end)}
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-xs text-muted" style={{ marginTop: 4 }}>
                                                The highlighted window is the free preview hook — token-gated plays
                                                stream this; holders get the full track. It also scores reels on RouGee.
                                            </p>
                                        </div>
                                    )}
                                    {duplicate ? (
                                        <div style={{ marginTop: 10, padding: '10px 12px', borderRadius: 'var(--radius)', background: 'rgba(248,113,113,0.12)', border: '1px solid rgba(248,113,113,0.4)' }}>
                                            <p className="text-xs" style={{ color: '#f87171', margin: 0 }}>
                                                ⚠ This exact audio is already minted as <strong>{duplicate.title}</strong> by {duplicate.artist}
                                                {duplicate.mintDate ? ` on ${duplicate.mintDate}` : ''}.{' '}
                                                <Link to={`/track/${duplicate.id}`} style={{ color: '#f87171', textDecoration: 'underline' }}>View the original</Link>
                                            </p>
                                        </div>
                                    ) : audioHash && !analyzing ? (
                                        <p className="text-xs" style={{ color: '#34d399', marginTop: 8 }}>
                                            ✓ Original — this master hasn't been minted on qRougee before.
                                        </p>
                                    ) : null}
                                </div>
                            )}
                        </div>

                        <div className="form-group">
                            <label className="form-label">Cover Art</label>
                            <div className="upload-area" onClick={() => document.getElementById('cover-upload')?.click()}
                                style={{ padding: 24 }}>
                                {coverPreviewUrl ? (
                                    <img
                                        src={coverPreviewUrl}
                                        alt="Cover preview"
                                        style={{
                                            width: 120, height: 120, objectFit: 'cover',
                                            borderRadius: 'var(--radius)', marginBottom: 8,
                                        }}
                                    />
                                ) : (
                                    <UploadIcon />
                                )}
                                <p>{coverFile ? coverFile.name : 'Upload cover image (1:1 recommended)'}</p>
                            </div>
                            <input id="cover-upload" type="file" accept="image/*" style={{ display: 'none' }}
                                onChange={e => setCoverFile(e.target.files?.[0] || null)} />
                        </div>

                        <div className="form-group">
                            <label className="form-label">Track Title *</label>
                            <input type="text" className="form-input" placeholder="Enter track title"
                                value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} required />
                        </div>

                        <div className="form-group">
                            <label className="form-label">Artist Name *</label>
                            <input type="text" className="form-input" placeholder="Enter artist name"
                                value={form.artist} onChange={e => setForm({ ...form, artist: e.target.value })} required />
                        </div>

                        <div className="form-group">
                            <label className="form-label">
                                Song Ticker
                                <span className="text-xs text-muted" style={{ fontWeight: 400, marginLeft: 6 }}>
                                    (like a stock symbol for your track)
                                </span>
                            </label>
                            <div style={{ position: 'relative' }}>
                                <input type="text" className="form-input"
                                    placeholder={form.title
                                        ? `Will use: ${(form.title).replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8) || 'TRACK'}`
                                        : 'Enter title first...'}
                                    value={form.ticker}
                                    onChange={e => setForm({ ...form, ticker: e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8) })}
                                    maxLength={8}
                                    style={{ textTransform: 'uppercase', letterSpacing: '0.05em' }}
                                />
                            </div>
                            <p className="text-xs text-muted" style={{ marginTop: 6, lineHeight: 1.4 }}>
                                A short unique name for your song on-chain. Think stock tickers:
                                <strong> MOONBEAT</strong>, <strong>NEONDRP</strong>, <strong>VIBES</strong>.
                                {!form.ticker && form.title && (
                                    <span> Leave blank to use <strong>
                                        {form.title.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8) || 'TRACK'}
                                    </strong>.</span>
                                )}
                            </p>
                        </div>

                        <div className="form-group">
                            <label className="form-label">Genre</label>
                            <select className="form-input" value={form.genre}
                                onChange={e => setForm({ ...form, genre: e.target.value })}>
                                <option value="">Select a genre</option>
                                {GENRES.map(g => (
                                    <option key={g} value={g}>{g}</option>
                                ))}
                            </select>
                        </div>

                        <div className="form-group">
                            <label className="form-label">Collaborators</label>
                            <input type="text" className="form-input" placeholder="Comma-separated wallet addresses"
                                value={form.collaborators} onChange={e => setForm({ ...form, collaborators: e.target.value })} />
                        </div>

                        <div className="form-group">
                            <label className="form-label">Description</label>
                            <textarea className="form-input" placeholder="Tell listeners about this track..."
                                value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} rows={3} />
                        </div>
                    </>
                )}

                {/* ── Step 1: Mint NFT Review ───────────────── */}
                {step === 1 && (
                    <>
                        <h3 style={{ marginBottom: 16 }}>
                            <Settings size={18} style={{ verticalAlign: -3, marginRight: 6 }} />
                            Master NFT Preview
                        </h3>
                        <div className="chain-info" style={{ marginBottom: 24 }}>
                            <div className="chain-info-title">Transaction Details</div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Network</span>
                                <span className="chain-info-value">RougeChain {getNetwork().label}</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Action</span>
                                <span className="chain-info-value">createCollection + mint</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Song</span>
                                <span className="chain-info-value">{form.title} — {form.artist}</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">NFT Type</span>
                                <span className="chain-info-value">1-of-1 Master Rights NFT</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Signature</span>
                                <span className="chain-info-value">ML-DSA-65 (post-quantum)</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Audio</span>
                                <span className="chain-info-value">{audioFile ? audioFile.name : 'None'}</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Cover</span>
                                <span className="chain-info-value">{coverFile ? coverFile.name : 'None'}</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Est. Cost</span>
                                <span className="chain-info-value">{FEE_COLLECTION + FEE_MINT} XRGE</span>
                            </div>
                        </div>
                        <p className="text-sm text-muted">
                            This NFT represents the master ownership and royalty rights for this track.
                            It will be minted to your wallet and can be used to configure tokenomics.
                        </p>
                    </>
                )}

                {/* ── Step 2: Tokenomics Config ─────────────── */}
                {step === 2 && (
                    <>
                        <h3 style={{ marginBottom: 16 }}>
                            <Coins size={18} style={{ verticalAlign: -3, marginRight: 6 }} />
                            Configure Song Tokenomics
                        </h3>

                        <div className="form-group">
                            <label className="form-label">Token Ticker</label>
                            <input type="text" className="form-input"
                                value={form.ticker}
                                onChange={e => setForm({ ...form, ticker: e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 10) })}
                                placeholder={(form.title || 'TRACK').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 10)}
                                maxLength={10} />
                            <p className="text-xs text-muted" style={{ marginTop: 4 }}>
                                The on-chain ticker for your song token (e.g. STRESS, MOONLIGHT). Max 10 characters.
                                {!form.ticker && form.title && (
                                    <span> Default: <strong>{form.title.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 10)}</strong></span>
                                )}
                            </p>
                        </div>

                        <div className="form-group">
                            <label className="form-label">Total Token Supply</label>
                            <input type="number" className="form-input"
                                value={form.tokenSupply}
                                onChange={e => setForm({ ...form, tokenSupply: parseInt(e.target.value) || 0 })}
                                min={1000} max={100_000_000} />
                            <p className="text-xs text-muted" style={{ marginTop: 4 }}>
                                Song tokens represent fractional participation in this track's ecosystem.
                            </p>
                        </div>

                        <div className="form-group">
                            <label className="form-label">
                                Royalty Split {splitTotal !== 100 && (
                                    <span style={{ color: '#f87171', marginLeft: 8 }}>
                                        (total: {splitTotal}% — must equal 100%)
                                    </span>
                                )}
                            </label>
                            <div className="split-grid">
                                <div className="split-item">
                                    <label className="text-xs">Artist %</label>
                                    <input type="number" className="form-input" min={0} max={100}
                                        value={form.royaltySplit.artist}
                                        onChange={e => updateSplit('artist', parseInt(e.target.value) || 0)} />
                                </div>
                                <div className="split-item">
                                    <label className="text-xs">Token Holders %</label>
                                    <input type="number" className="form-input" min={0} max={100}
                                        value={form.royaltySplit.tokenHolders}
                                        onChange={e => updateSplit('tokenHolders', parseInt(e.target.value) || 0)} />
                                </div>
                                <div className="split-item">
                                    <label className="text-xs">Collaborators %</label>
                                    <input type="number" className="form-input" min={0} max={100}
                                        value={form.royaltySplit.collaborators}
                                        onChange={e => updateSplit('collaborators', parseInt(e.target.value) || 0)} />
                                </div>
                                <div className="split-item">
                                    <label className="text-xs">Platform %</label>
                                    <input type="number" className="form-input" min={0} max={100}
                                        value={form.royaltySplit.platform}
                                        onChange={e => updateSplit('platform', parseInt(e.target.value) || 0)} />
                                </div>
                            </div>
                            {/* Visual bar */}
                            {splitTotal === 100 && (
                                <div className="split-bar">
                                    <div style={{ width: `${form.royaltySplit.artist}%`, background: 'var(--accent)' }}
                                        title={`Artist ${form.royaltySplit.artist}%`} />
                                    <div style={{ width: `${form.royaltySplit.tokenHolders}%`, background: '#8b5cf6' }}
                                        title={`Holders ${form.royaltySplit.tokenHolders}%`} />
                                    <div style={{ width: `${form.royaltySplit.collaborators}%`, background: '#06b6d4' }}
                                        title={`Collabs ${form.royaltySplit.collaborators}%`} />
                                    <div style={{ width: `${form.royaltySplit.platform}%`, background: '#64748b' }}
                                        title={`Platform ${form.royaltySplit.platform}%`} />
                                </div>
                            )}
                        </div>

                        <div className="form-group">
                            <label className="form-label">Secondary-sale royalty %</label>
                            <input type="number" className="form-input" min={0} max={25} step={0.5}
                                value={form.secondaryRoyaltyPct}
                                onChange={e => setForm({ ...form, secondaryRoyaltyPct: Math.min(MAX_ROYALTY_PCT, Math.max(0, parseFloat(e.target.value) || 0)) })} />
                            <p className="text-xs text-muted" style={{ marginTop: 4 }}>
                                The royalty you earn on every <strong>resale</strong> of the master &amp; collectibles —
                                separate from the revenue split above. Industry standard is 5–10%.
                            </p>
                        </div>

                        <div className="form-group">
                            <label className="form-label">
                                Collaborator royalty splits{' '}
                                <span className="text-xs text-muted">(optional — real per-address payouts)</span>
                                {form.royaltyPayees.length > 0 && payeesTotal !== 100 && (
                                    <span style={{ color: '#f87171', marginLeft: 8 }}>
                                        (total: {payeesTotal}% — must equal 100%)
                                    </span>
                                )}
                            </label>
                            <p className="text-xs text-muted" style={{ margin: '0 0 10px' }}>
                                Split every royalty among collaborators. When set, an on-chain splitter contract is
                                deployed at mint and set as the royalty recipient, so payouts fan automatically —
                                no manual distribution. Leave empty to keep all royalties yourself.
                            </p>
                            {form.royaltyPayees.map((p, i) => (
                                <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'flex-start' }}>
                                    <input
                                        className="form-input"
                                        placeholder="rouge1… address"
                                        value={p.address}
                                        onChange={e => updatePayee(i, { address: e.target.value })}
                                        style={{ flex: 2, fontFamily: 'monospace', fontSize: '0.72rem' }}
                                    />
                                    <input
                                        className="form-input"
                                        placeholder="label (optional)"
                                        value={p.name || ''}
                                        onChange={e => updatePayee(i, { name: e.target.value })}
                                        style={{ flex: 1, fontSize: '0.72rem' }}
                                    />
                                    <input
                                        type="number"
                                        className="form-input"
                                        min={0}
                                        max={100}
                                        value={p.pct}
                                        onChange={e => updatePayee(i, { pct: parseInt(e.target.value) || 0 })}
                                        style={{ width: 70 }}
                                    />
                                    <button
                                        type="button"
                                        className="btn btn-secondary"
                                        onClick={() => removePayee(i)}
                                        style={{ padding: '6px 10px' }}
                                        aria-label="Remove collaborator"
                                    >
                                        <Trash2 size={14} />
                                    </button>
                                </div>
                            ))}
                            <button type="button" className="btn btn-secondary" style={{ fontSize: '0.8rem' }} onClick={addPayee}>
                                + Add collaborator
                            </button>
                        </div>

                        <div className="form-group">
                            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer' }}>
                                <input
                                    type="checkbox"
                                    checked={form.freeStream}
                                    onChange={e => setForm({ ...form, freeStream: e.target.checked })}
                                    style={{ width: 18, height: 18, marginTop: 2, flexShrink: 0, cursor: 'pointer' }}
                                />
                                <span>
                                    <span className="form-label" style={{ display: 'block' }}>Free streaming</span>
                                    <span className="text-xs text-muted">
                                        Unlimited free plays for everyone — no token needed to listen. Your song token is
                                        still created for trading &amp; royalties. Great for discovery.
                                    </span>
                                </span>
                            </label>
                        </div>

                        <div className="form-group" style={form.freeStream ? { opacity: 0.45, pointerEvents: 'none' } : undefined}>
                            <label className="form-label">Play Gate (tokens required for unlimited streaming)</label>
                            <input type="number" className="form-input"
                                value={form.playGateThreshold}
                                onChange={e => setForm({ ...form, playGateThreshold: parseInt(e.target.value) || 0 })}
                                min={0} disabled={form.freeStream} />
                            <p className="text-xs text-muted" style={{ marginTop: 4 }}>
                                {form.freeStream
                                    ? 'Disabled — this track streams free for everyone.'
                                    : 'First 3 plays are free. Users need this many tokens for unlimited plays. Set 0 to disable.'}
                            </p>
                        </div>

                        <div className="form-group">
                            <label className="form-label">Premium Access (tokens for exclusive content)</label>
                            <input type="number" className="form-input"
                                value={form.premiumThreshold}
                                onChange={e => setForm({ ...form, premiumThreshold: parseInt(e.target.value) || 0 })}
                                min={0} />
                            <p className="text-xs text-muted" style={{ marginTop: 4 }}>
                                Hold this many tokens to unlock stems, remixes, and behind-the-scenes content.
                            </p>
                        </div>

                        <h3 style={{ marginTop: 32, marginBottom: 16 }}>
                            <Coins size={18} style={{ verticalAlign: -3, marginRight: 6 }} />
                            Liquidity Pool
                        </h3>
                        <p className="text-sm text-muted" style={{ marginBottom: 16 }}>
                            A DEX pool makes your token tradeable immediately after launch. You set how many tokens
                            go into the pool and how much XRGE to pair them with — this determines the starting price.
                        </p>

                        <div className="form-group">
                            <label className="form-label">% of supply into pool</label>
                            <input type="number" className="form-input"
                                value={form.poolPct}
                                onChange={e => setForm({ ...form, poolPct: Math.min(50, Math.max(1, parseInt(e.target.value) || 1)) })}
                                min={1} max={50} />
                            <p className="text-xs text-muted" style={{ marginTop: 4 }}>
                                {Math.floor(form.tokenSupply * (form.poolPct / 100)).toLocaleString()} tokens will go into the pool ({form.poolPct}% of {form.tokenSupply.toLocaleString()}).
                                The rest stay in your wallet.
                            </p>
                        </div>

                        <div className="form-group">
                            <label className="form-label">XRGE to pair</label>
                            <input type="number" className="form-input"
                                value={form.poolXrge}
                                onChange={e => setForm({ ...form, poolXrge: Math.max(10, parseInt(e.target.value) || 10) })}
                                min={10} />
                            <p className="text-xs text-muted" style={{ marginTop: 4 }}>
                                More XRGE = higher starting price and more stable trading. This comes from your wallet balance.
                            </p>
                        </div>

                        {(() => {
                            const poolTokens = Math.floor(form.tokenSupply * (form.poolPct / 100));
                            const pricePerToken = poolTokens > 0 ? form.poolXrge / poolTokens : 0;
                            const fdv = pricePerToken * form.tokenSupply;
                            return (
                                <div style={{
                                    padding: '14px 16px', borderRadius: 'var(--radius)',
                                    background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)',
                                    marginBottom: 16,
                                }}>
                                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 8 }}>
                                        Pool Preview
                                    </div>
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                                        <div>
                                            <div className="text-xs text-muted">Starting Price</div>
                                            <div style={{ fontSize: '1rem', fontWeight: 600 }}>
                                                {pricePerToken >= 0.001 ? pricePerToken.toFixed(4) : pricePerToken.toExponential(2)} XRGE
                                            </div>
                                        </div>
                                        <div>
                                            <div className="text-xs text-muted">Fully Diluted Value</div>
                                            <div style={{ fontSize: '1rem', fontWeight: 600 }}>
                                                {fdv >= 1 ? fdv.toLocaleString(undefined, { maximumFractionDigits: 0 }) : fdv.toFixed(4)} XRGE
                                            </div>
                                        </div>
                                        <div>
                                            <div className="text-xs text-muted">Pool Tokens</div>
                                            <div style={{ fontSize: '0.9rem', fontWeight: 500 }}>{poolTokens.toLocaleString()}</div>
                                        </div>
                                        <div>
                                            <div className="text-xs text-muted">Pool XRGE</div>
                                            <div style={{ fontSize: '0.9rem', fontWeight: 500 }}>{form.poolXrge.toLocaleString()}</div>
                                        </div>
                                    </div>
                                </div>
                            );
                        })()}
                    </>
                )}

                {/* ── Step 3: Collectible Config ─────────────── */}
                {step === 3 && (
                    <>
                        <h3 style={{ marginBottom: 16 }}>
                            <Settings size={18} style={{ verticalAlign: -3, marginRight: 6 }} />
                            Album Cover Collectible
                        </h3>
                        <p className="text-sm text-muted" style={{ marginBottom: 20 }}>
                            Let fans mint the album cover as a collectible NFT. Token holders can get free or discounted mints.
                        </p>

                        <div className="form-group" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                            <label style={{
                                position: 'relative', display: 'inline-block', width: 44, height: 24,
                                cursor: 'pointer',
                            }}>
                                <input type="checkbox" checked={form.collectibleEnabled}
                                    onChange={e => setForm({ ...form, collectibleEnabled: e.target.checked })}
                                    style={{ opacity: 0, width: 0, height: 0 }} />
                                <span style={{
                                    position: 'absolute', inset: 0, borderRadius: 12,
                                    background: form.collectibleEnabled ? 'var(--accent)' : 'var(--border)',
                                    transition: 'background .2s',
                                }}>
                                    <span style={{
                                        position: 'absolute', left: form.collectibleEnabled ? 22 : 2,
                                        top: 2, width: 20, height: 20, borderRadius: '50%',
                                        background: '#fff', transition: 'left .2s',
                                    }} />
                                </span>
                            </label>
                            <span style={{ fontWeight: 500 }}>Enable collectible minting</span>
                        </div>

                        {form.collectibleEnabled && (
                            <>
                                <div className="form-group">
                                    <label className="form-label">Max Supply</label>
                                    <input type="number" className="form-input"
                                        value={form.collectibleMaxSupply}
                                        onChange={e => setForm({ ...form, collectibleMaxSupply: Math.max(0, parseInt(e.target.value) || 0) })}
                                        min={0} />
                                    <p className="text-xs text-muted" style={{ marginTop: 4 }}>
                                        Maximum number of collectible mints. Set 0 for unlimited{nativeLock ? ` (an on-chain locked edition needs a cap, so 0 means ${LOCKED_DEFAULT_MAX_SUPPLY.toLocaleString()})` : ''}.
                                    </p>
                                    <p className="text-xs" style={{ marginTop: 4, color: nativeLock ? '#4ade80' : undefined }}>
                                        {nativeLock
                                            ? (coverFile
                                                ? 'Locked on chain: every mint is a copy of your cover, enforced by the network.'
                                                : 'Add cover art to lock the edition on chain.')
                                            : 'Every mint is a copy of your cover (enforced by qRougee; on-chain locking is not live on this network yet).'}
                                    </p>
                                    {lockedPreview && (
                                        <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 8 }}>
                                            <img src={lockedPreview.uri} alt="On-chain version of your cover"
                                                style={{ width: 96, height: 96, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--border)' }} />
                                            <p className="text-xs text-muted" style={{ margin: 0 }}>
                                                This is the exact image stored on chain forever
                                                ({(lockedPreview.bytes / 1024).toFixed(1)} of {LOCKED_IMAGE_MAX_BYTES / 1024} KB).
                                                Your full-size cover is kept on IPFS, linked and fingerprinted (sha256) in the edition.
                                            </p>
                                        </div>
                                    )}
                                    {lockedPreviewError && (
                                        <p className="text-xs" role="alert" style={{ color: '#f87171', marginTop: 4 }}>{lockedPreviewError}</p>
                                    )}
                                </div>

                                <div className="form-group">
                                    <label className="form-label">Mint Price (XRGE)</label>
                                    <input type="number" className="form-input"
                                        value={form.collectibleMintPrice}
                                        onChange={e => setForm({ ...form, collectibleMintPrice: Math.max(0, parseFloat(e.target.value) || 0) })}
                                        min={0} step={0.1} />
                                    <p className="text-xs text-muted" style={{ marginTop: 4 }}>
                                        Price per mint in XRGE. Revenue goes to the artist.
                                    </p>
                                </div>

                                <div className="form-group" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                                    <label style={{
                                        position: 'relative', display: 'inline-block', width: 44, height: 24,
                                        cursor: 'pointer',
                                    }}>
                                        <input type="checkbox" checked={form.collectibleTokenGate}
                                            onChange={e => setForm({ ...form, collectibleTokenGate: e.target.checked })}
                                            style={{ opacity: 0, width: 0, height: 0 }} />
                                        <span style={{
                                            position: 'absolute', inset: 0, borderRadius: 12,
                                            background: form.collectibleTokenGate ? 'var(--accent)' : 'var(--border)',
                                            transition: 'background .2s',
                                        }}>
                                            <span style={{
                                                position: 'absolute', left: form.collectibleTokenGate ? 22 : 2,
                                                top: 2, width: 20, height: 20, borderRadius: '50%',
                                                background: '#fff', transition: 'left .2s',
                                            }} />
                                        </span>
                                    </label>
                                    <span style={{ fontWeight: 500 }}>Token holder discount</span>
                                </div>

                                {form.collectibleTokenGate && (
                                    <div className="form-group">
                                        <label className="form-label">Discount for token holders (%)</label>
                                        <input type="number" className="form-input"
                                            value={form.collectibleDiscountPct}
                                            onChange={e => setForm({ ...form, collectibleDiscountPct: Math.min(100, Math.max(0, parseInt(e.target.value) || 0)) })}
                                            min={0} max={100} />
                                        <p className="text-xs text-muted" style={{ marginTop: 4 }}>
                                            100% = free mint for holders. 50% = half price. Holders must have at least 1 song token.
                                        </p>
                                    </div>
                                )}

                                <div style={{
                                    padding: '14px 16px', borderRadius: 'var(--radius)',
                                    background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)',
                                    marginBottom: 16,
                                }}>
                                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 8 }}>
                                        Collectible Preview
                                    </div>
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                                        <div>
                                            <div className="text-xs text-muted">Supply</div>
                                            <div style={{ fontSize: '1rem', fontWeight: 600 }}>
                                                {form.collectibleMaxSupply > 0 ? form.collectibleMaxSupply.toLocaleString() : 'Unlimited'}
                                            </div>
                                        </div>
                                        <div>
                                            <div className="text-xs text-muted">Public Price</div>
                                            <div style={{ fontSize: '1rem', fontWeight: 600 }}>{form.collectibleMintPrice} XRGE</div>
                                        </div>
                                        <div>
                                            <div className="text-xs text-muted">Holder Price</div>
                                            <div style={{ fontSize: '1rem', fontWeight: 600 }}>
                                                {form.collectibleTokenGate
                                                    ? form.collectibleDiscountPct >= 100
                                                        ? 'Free'
                                                        : `${(form.collectibleMintPrice * (1 - form.collectibleDiscountPct / 100)).toFixed(2)} XRGE`
                                                    : `${form.collectibleMintPrice} XRGE`}
                                            </div>
                                        </div>
                                        <div>
                                            <div className="text-xs text-muted">Revenue To</div>
                                            <div style={{ fontSize: '1rem', fontWeight: 600 }}>Artist</div>
                                        </div>
                                    </div>
                                </div>
                            </>
                        )}
                    </>
                )}

                {/* ── Step 4: Publish ───────────────────────── */}
                {step === 4 && (
                    <>
                        <h3 style={{ marginBottom: 16 }}>
                            <Send size={18} style={{ verticalAlign: -3, marginRight: 6 }} />
                            Ready to Publish
                        </h3>
                        <div className="chain-info" style={{ marginBottom: 24 }}>
                            <div className="chain-info-title">Summary</div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Track</span>
                                <span className="chain-info-value">{form.title} — {form.artist}</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Genre</span>
                                <span className="chain-info-value">{form.genre || 'Unset'}</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Token Supply</span>
                                <span className="chain-info-value">{form.tokenSupply.toLocaleString()}</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Royalties</span>
                                <span className="chain-info-value">
                                    {form.royaltySplit.artist}% artist · {form.royaltySplit.tokenHolders}% holders · {form.royaltySplit.collaborators}% collabs · {form.royaltySplit.platform}% platform
                                </span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Play Gate</span>
                                <span className="chain-info-value">
                                    {form.freeStream ? 'Free streaming' : form.playGateThreshold > 0 ? `${form.playGateThreshold} tokens` : 'Disabled'}
                                </span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Pool Seed</span>
                                <span className="chain-info-value">
                                    {Math.floor(form.tokenSupply * (form.poolPct / 100)).toLocaleString()} tokens + {form.poolXrge.toLocaleString()} XRGE
                                </span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Starting Price</span>
                                <span className="chain-info-value">
                                    {(() => {
                                        const p = form.poolXrge / Math.floor(form.tokenSupply * (form.poolPct / 100));
                                        return p >= 0.001 ? p.toFixed(4) : p.toExponential(2);
                                    })()} XRGE/token
                                </span>
                            </div>
                            {form.collectibleEnabled && (
                                <>
                                    <div className="chain-info-row">
                                        <span className="chain-info-label">Collectible</span>
                                        <span className="chain-info-value">
                                            {form.collectibleMaxSupply > 0 ? `${form.collectibleMaxSupply} max` : 'Unlimited'} @ {form.collectibleMintPrice} XRGE
                                            {form.collectibleTokenGate && form.collectibleDiscountPct >= 100 ? ' (free for holders)' : form.collectibleTokenGate ? ` (${form.collectibleDiscountPct}% off for holders)` : ''}
                                        </span>
                                    </div>
                                </>
                            )}
                            <div className="chain-info-row">
                                <span className="chain-info-label">Transactions</span>
                                <span className="chain-info-value">
                                    createCollection + mint + createToken + createPool{form.collectibleEnabled ? ' + collectibleCollection' : ''}
                                </span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Fees</span>
                                <span className="chain-info-value">{cost.fees.toLocaleString()} XRGE</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Into your song's pool</span>
                                <span className="chain-info-value">{cost.pool.toLocaleString()} XRGE</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Total needed</span>
                                <span className="chain-info-value">{cost.total.toLocaleString()} XRGE</span>
                            </div>
                        </div>

                        {short > 0 && !isMinting && (
                            <p role="alert" className="text-sm" style={{ color: '#f87171', textAlign: 'center', marginBottom: 12 }}>
                                You have {balance} XRGE. You need {short.toLocaleString()} more to publish
                                {shownBalance >= cost.fees + MIN_POOL_XRGE ? `, or put less in the pool (${MIN_POOL_XRGE} minimum).` : '.'}
                            </p>
                        )}

                        {!payeesValid && (
                            <p className="text-xs" style={{ color: '#f87171', textAlign: 'center', marginBottom: 8 }}>
                                Collaborator splits must total 100% and every address must be filled in.
                            </p>
                        )}
                        <button
                            className="btn btn-primary"
                            disabled={isMinting || !payeesValid}
                            onClick={handlePublish}
                            style={{ width: '100%', padding: '14px 20px' }}
                        >
                            {isMinting ? (
                                <>
                                    <Loader size={16} className="spin" />
                                    {mintStep}
                                </>
                            ) : (
                                <>
                                    <Send size={16} />
                                    Publish to RougeChain
                                </>
                            )}
                        </button>
                        <p className="text-xs text-muted" style={{ textAlign: 'center', marginTop: 8 }}>
                            By publishing, you confirm ownership of this content. All transactions signed with ML-DSA-65.
                        </p>
                    </>
                )}

                {/* ── Navigation ─────────────────────────────── */}
                {step < 4 && (
                    <div className="wizard-nav">
                        {step > 0 && (
                            <button className="btn btn-secondary" onClick={() => setStep(s => s - 1)}>
                                <ChevronLeft size={16} /> Back
                            </button>
                        )}
                        <div style={{ flex: 1 }} />
                        <button
                            className="btn btn-primary"
                            disabled={!canProceed()}
                            onClick={() => setStep(s => s + 1)}
                        >
                            Next <ChevronRight size={16} />
                        </button>
                    </div>
                )}
            </div>

            <style>{`
                @keyframes spin {
                    from { transform: rotate(0deg); }
                    to { transform: rotate(360deg); }
                }
                .spin { animation: spin 1s linear infinite; }
            `}</style>

            {/* Upload Progress Overlay */}
            {isMinting && (
                <div style={{
                    position: 'fixed', inset: 0, zIndex: 1000,
                    background: 'rgba(0,0,0,0.7)', backdropFilter: 'blur(8px)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}>
                    <div style={{
                        background: 'var(--bg)', borderRadius: 'var(--radius-lg)',
                        padding: '48px 40px', textAlign: 'center', maxWidth: 400, width: '90%',
                        border: '1px solid var(--border)',
                    }}>
                        <Loader size={40} className="spin" style={{ color: 'var(--fg)', marginBottom: 20 }} />
                        <h3 style={{ marginBottom: 8 }}>Publishing to RougeChain</h3>
                        <p className="text-muted" style={{ marginBottom: 20, fontSize: '0.875rem' }}>{mintStep}</p>
                        <div style={{
                            height: 4, borderRadius: 2, background: 'var(--border)',
                            overflow: 'hidden',
                        }}>
                            <div style={{
                                height: '100%', background: 'var(--fg)', borderRadius: 2,
                                animation: 'progress-indeterminate 1.5s ease-in-out infinite',
                                width: '40%',
                            }} />
                        </div>
                    </div>
                </div>
            )}

            <style>{`
                @keyframes progress-indeterminate {
                    0% { transform: translateX(-100%); }
                    100% { transform: translateX(350%); }
                }
            `}</style>
        </div>
    );
}
