import { Term } from '../components/Onboarding';
import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
    Upload as UploadIcon, Music, CheckCircle, Loader, AlertCircle,
    ChevronRight, ChevronLeft, Send, FileText, Trash2, Clock
} from 'lucide-react';
import { useWallet } from '../hooks/useWallet';
import { useRougeChain } from '../hooks/useRougeChain';
import { pinFolder, pinJson, getUploadAuth } from '../utils/pinata';
import { type RoyaltySplit, type RoyaltyPayee, GENRES, formatDuration } from '../data/mockData';
import { deploySplitter } from '../utils/royaltySplitter';
import { getApiBase, getNetwork } from '../config/network';
import { analyzeAudio } from '../utils/audioAnalysis';
import { Choice, NumberField } from '../components/ReleaseFields';
import WaveformPreview from '../components/WaveformPreview';
import { useNftTracks } from '../hooks/useNftTracks';
import * as ext from '../utils/extensionSigner';
import { lockedEditionActive, coverToLockedImage, sha256Hex, collectibleArtAttributes, LOCKED_DEFAULT_MAX_SUPPLY } from '../utils/lockedEdition';
import { COLLECTIBLE_TYPE } from '../utils/artLock';
import { uploadCost, xrgeShort, FEE_COLLECTION, FEE_SPLITTER, MIN_POOL_XRGE } from '../utils/uploadCost';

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

const STEPS = ['Your song', 'Listening', 'Release'];
const LAST_STEP = STEPS.length - 1;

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
    const { isConnected, balance, walletKeys, isExtensionWallet, address } = useWallet();
    const rc = useRougeChain();
    const [step, setStep] = useState(0);
    const [form, setForm] = useState<MintForm>({ ...DEFAULT_FORM });
    const [coverFile, setCoverFile] = useState<File | null>(null);
    // Does this network enforce native locked editions (LOCKED_EDITION)?
    const [nativeLock, setNativeLock] = useState(false);
    useEffect(() => { lockedEditionActive(rc).then(setNativeLock); }, [rc]);
    // The exact on-chain image the creator will sign, shown before minting.
    const [lockedPreview, setLockedPreview] = useState<{ uri: string } | null>(null);
    const [lockedPreviewError, setLockedPreviewError] = useState<string | null>(null);
    useEffect(() => {
        let cancelled = false;
        if (!nativeLock || !coverFile || !form.collectibleEnabled) { setLockedPreview(null); setLockedPreviewError(null); return; }
        coverToLockedImage(coverFile)
            .then(uri => { if (!cancelled) { setLockedPreview({ uri }); setLockedPreviewError(null); } })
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
    const { allTracksUnfiltered, refetch } = useNftTracks();
    const duplicate = useMemo(
        () => (audioHash ? allTracksUnfiltered.find((t) => t.audioHash && t.audioHash === audioHash) : undefined),
        [audioHash, allTracksUnfiltered],
    );
    const [isMinting, setIsMinting] = useState(false);
    const [mintSuccess, setMintSuccess] = useState(false);
    const [mintError, setMintError] = useState<string | null>(null);
    // The error box sits at the top of a long page; bring it into view when it
    // appears so a failed mint isn't silently off-screen.
    const topRef = useRef<HTMLHeadingElement | null>(null);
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
    const [showMore, setShowMore] = useState(false);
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
        setStep(draft.audioFileName ? 0 : Math.min(draft.step, LAST_STEP));
        setActiveDraftId(draft.id);
        setShowDrafts(false);
        setMintSuccess(false);
        setMintError(draft.audioFileName ? `Choose your song file again (“${draft.audioFileName}”). Drafts don’t keep the audio.` : null);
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
        if (step === 1) return splitTotal === 100 && payeesValid;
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
            setMintError('Add your song file first.');
            setStep(0);
            return;
        }
        if (duplicate) {
            setMintError(`This song is already on qRougee as "${duplicate.title}" by ${duplicate.artist}, so it can't be released again.`);
            return;
        }
        setIsMinting(true);
        setMintError(null);
        // Once the first payment goes through, starting over would pay twice.
        let partlyDone = false;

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
                    `Releasing this song takes ${cost.total.toLocaleString()} XRGE and you have ${have.toLocaleString('en-US', { maximumFractionDigits: 2 })}. ` +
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
            setMintStep('Uploading your song…');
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
            setMintStep('Getting ready. If your wallet asks, approve it.');
            const pinAuth = await getUploadAuth({ publicKey: walletKeys.publicKey, walletKeys, isExtension: isExtensionWallet });
            setMintStep('Uploading your song…');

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
                setMintStep('Setting up payouts for your collaborators…');
                try {
                    const { address: splitterAddr } = await deploySplitter(
                        rc,
                        { publicKey: walletKeys.publicKey, walletKeys, isExtension: isExtensionWallet },
                        splitPayees,
                    );
                    royaltyRecipient = splitterAddr;
                } catch (splitErr) {
                    throw new Error(
                        `Couldn't set up payouts for your collaborators (${splitErr instanceof Error ? splitErr.message : String(splitErr)}). ` +
                        'Your song wasn\'t released. Try again, or remove the collaborator payouts.',
                    );
                }
            }

            // Secondary-sale royalty (bps). This is the resale royalty, NOT the
            // primary revenue split — keep it in the industry 5–10% range.
            // Same 0–25% cap as the form, enforced here too (a restored draft or edited
            // storage could otherwise carry up to 100%).
            const secondaryRoyaltyBps = Math.round(Math.min(MAX_ROYALTY_PCT, Math.max(0, Number(form.secondaryRoyaltyPct) || 0)) * 100);

            // Step 3: Create NFT Collection on-chain
            setMintStep('Registering your song…');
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

            partlyDone = true;

            // Step 4: Wait for collection to be mined, then mint
            setMintStep('Confirming…');
            await rc.nft.waitForCollection(collectionId, { timeoutMs: 30_000, pollMs: 1_000 });

            setMintStep('Adding it to your wallet…');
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
            setMintStep('Making your song token…');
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
            setMintStep('Confirming your song token…');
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
            setMintStep('Opening token sales…');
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
                setMintStep("Your song is out, but token sales didn't open. You can open them on the Trade page.");
                await new Promise(r => setTimeout(r, 2000));
            }

            // Step 7: Create collectible album cover collection (if enabled)
            let collectibleColId: string | undefined;
            let collectibleError: string | null = null;
            if (form.collectibleEnabled) {
                setMintStep('Making your cover collectible…');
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
            refetch({ force: true }).catch(() => {});
            if (activeDraftId) { removeDraft(activeDraftId); }
        } catch (err) {
            setIsMinting(false);
            const why = err instanceof Error ? err.message : 'Something went wrong.';
            setMintError(partlyDone
                ? `Your release stopped partway (${why.replace(/\.$/, '')}). Some of it already went through and was paid for, so don't start over yet. Check your Library first.`
                : why);
        }
    };

    // ── Not connected ──────────────────────────────────────────────
    if (!isConnected) {
        return (
            <div className="page-container">
                <div className="empty-state" style={{ paddingTop: 120 }}>
                    <UploadIcon />
                    <h3>Release your music</h3>
                    <p style={{ marginBottom: 20 }}>
First you need a wallet. It's your account here: free, ready in seconds, no email.
                    </p>
                    <Link to="/wallet" className="btn btn-primary">Get started</Link>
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
                    <h3>Your song is out!</h3>
                    <p style={{ marginBottom: 20 }}>
                        "{form.title}" by {form.artist} is live on qRougee, and you own it.
                        {mintResult.tokenSymbol ? ` Its song token is called ${mintResult.tokenSymbol}.` : ''}
                    </p>
                    {mintResult.collectibleError && (
                        <p role="alert" style={{ color: '#f87171', fontSize: '0.875rem', margin: '0 0 16px' }}>
                            {mintResult.collectibleError}
                        </p>
                    )}
                    <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap' }}>
                        <Link to={`/track/${mintResult.collectionId}_${mintResult.tokenId}`} className="btn btn-primary">Go to your song</Link>
                        <button
                            className="btn btn-secondary"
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
                            Release another
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    // ── Wizard ─────────────────────────────────────────────────────
    const autoTicker = (form.title || 'TRACK').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 10) || 'TRACK';
    const poolTokens = Math.floor(form.tokenSupply * (form.poolPct / 100));
    const firstPrice = poolTokens > 0 ? cost.pool / poolTokens : 0;
    const firstPriceText = `${firstPrice.toLocaleString('en-US', { maximumSignificantDigits: 3 })} XRGE`;
    const missingFirst = [!audioFile && 'your song', !form.title && 'a title', !form.artist && 'your artist name'].filter(Boolean) as string[];
    const onMainnet = getNetwork().id === 'mainnet';

    return (
        <div className="page-container">
            <h1 ref={topRef} style={{ marginBottom: 8, scrollMarginTop: 80 }}>Release a song</h1>
            <p className="text-muted" style={{ marginBottom: 24, maxWidth: 600 }}>
                It costs {cost.total.toLocaleString()} <Term k="xrge" /> with your current choices. You have {balance}.
                {short > 0 && onMainnet && (
                    <> <Link to="/apply" style={{ color: 'var(--tint)', fontWeight: 600 }}>New artist? Apply for free XRGE</Link></>
                )}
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
                        Saved as you go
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
                                    Step {Math.min(d.step, LAST_STEP) + 1} of {STEPS.length}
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
                {/* ── Step 1: Your song ──────────────────────── */}
                {step === 0 && (
                    <>
                        <div className="form-group">
                            <label className="form-label">Song file</label>
                            <div className="upload-area" onClick={() => document.getElementById('audio-upload')?.click()}>
                                <Music />
                                <p><strong>{audioFile ? 'Change song' : 'Choose your song'}</strong></p>
                                <p className="text-xs text-muted" style={{ marginTop: 4 }}>
                                    {audioFile ? audioFile.name : 'MP3, WAV or FLAC, up to 50MB'}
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
                                        <p className="text-xs text-muted" style={{ marginTop: 6 }}>Listening to your song…</p>
                                    )}
                                    {audioPeaks.length > 0 && (
                                        <div style={{ marginTop: 10 }}>
                                            <WaveformPreview
                                                peaks={audioPeaks}
                                                duration={audioDuration}
                                                previewStart={preview?.start}
                                                previewEnd={preview?.end}
                                            />
                                            {preview && (
                                                <p className="text-xs text-muted" style={{ marginTop: 6 }}>
                                                    The highlighted part ({formatDuration(preview.start)}–{formatDuration(preview.end)}) is
                                                    the short clip people hear as a preview and in RouGee reels.
                                                </p>
                                            )}
                                        </div>
                                    )}
                                    {duplicate ? (
                                        <div role="alert" style={{ marginTop: 10, padding: '10px 12px', borderRadius: 'var(--radius)', background: 'rgba(248,113,113,0.12)', border: '1px solid rgba(248,113,113,0.4)' }}>
                                            <p className="text-xs" style={{ color: '#f87171', margin: 0 }}>
                                                This song is already on qRougee as <strong>{duplicate.title}</strong> by {duplicate.artist}
                                                {duplicate.mintDate ? `, released ${duplicate.mintDate}` : ''}.{' '}
                                                <Link to={`/track/${duplicate.id}`} style={{ color: '#f87171', textDecoration: 'underline' }}>See it</Link>
                                            </p>
                                        </div>
                                    ) : null}
                                </div>
                            )}
                        </div>

                        <div className="form-group">
                            <label className="form-label">Cover art</label>
                            <div className="upload-area" onClick={() => document.getElementById('cover-upload')?.click()}
                                style={{ padding: 24 }}>
                                {coverPreviewUrl ? (
                                    <img
                                        src={coverPreviewUrl}
                                        alt="Your cover"
                                        style={{
                                            width: 120, height: 120, objectFit: 'cover',
                                            borderRadius: 'var(--radius)', marginBottom: 8,
                                        }}
                                    />
                                ) : (
                                    <UploadIcon />
                                )}
                                <p>{coverFile ? 'Change cover' : 'Choose a square picture'}</p>
                            </div>
                            <input id="cover-upload" type="file" accept="image/*" style={{ display: 'none' }}
                                onChange={e => setCoverFile(e.target.files?.[0] || null)} />
                        </div>

                        <div className="form-group">
                            <label className="form-label" htmlFor="up-title">Song title</label>
                            <input id="up-title" type="text" className="form-input"
                                value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} />
                        </div>

                        <div className="form-group">
                            <label className="form-label" htmlFor="up-artist">Artist name</label>
                            <input id="up-artist" type="text" className="form-input"
                                value={form.artist} onChange={e => setForm({ ...form, artist: e.target.value })} />
                            <p className="form-hint">Check the spelling. It can't be changed after release.</p>
                        </div>

                        <div className="form-group">
                            <label className="form-label" htmlFor="up-genre">Genre (optional)</label>
                            <select id="up-genre" className="form-input" value={form.genre}
                                onChange={e => setForm({ ...form, genre: e.target.value })}>
                                <option value="">Choose a genre</option>
                                {GENRES.map(g => (
                                    <option key={g} value={g}>{g}</option>
                                ))}
                            </select>
                        </div>

                        <div className="form-group">
                            <label className="form-label" htmlFor="up-about">About this song (optional)</label>
                            <textarea id="up-about" className="form-input" placeholder="What's the story behind it?"
                                value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} rows={3} />
                        </div>
                    </>
                )}

                {/* ── Step 2: Listening and support ──────────── */}
                {step === 1 && (
                    <>
                        <h3 style={{ marginBottom: 12 }}>Who can listen?</h3>
                        <div role="radiogroup" aria-label="Who can listen?" style={{ marginBottom: 28 }}>
                            <Choice
                                on={form.freeStream}
                                onPick={() => setForm({ ...form, freeStream: true })}
                                title="Everyone, free"
                                text="Anyone can play it as much as they like. Best for getting heard."
                            />
                            <Choice
                                on={!form.freeStream}
                                onPick={() => setForm({ ...form, freeStream: false })}
                                title="Supporters"
                                text={`Everyone gets 3 free plays. After that, they need ${Math.max(1, form.playGateThreshold).toLocaleString()} of your song tokens to keep listening.`}
                            />
                        </div>

                        <h3 style={{ marginBottom: 8 }}>Your <Term k="songToken">song token</Term></h3>
                        <p className="text-sm text-muted" style={{ marginBottom: 16 }}>
                            Every song comes with its own token, a coin fans can buy to support it. You keep{' '}
                            {(form.tokenSupply - poolTokens).toLocaleString()} and {poolTokens.toLocaleString()} go on sale.
                        </p>
                        <NumberField
                            id="up-pool"
                            label="XRGE to start sales with"
                            value={cost.pool}
                            min={MIN_POOL_XRGE}
                            onChange={poolXrge => setForm(f => ({ ...f, poolXrge }))}
                            hint={`This sits beside the tokens on sale and sets the first price: ${firstPriceText} each. More makes the price steadier. The least you can put in is ${MIN_POOL_XRGE}.`}
                        />

                        <details className="more-options" open={showMore} onToggle={e => setShowMore(e.currentTarget.open)}>
                            <summary>More options</summary>
                            <p className="text-sm text-muted" style={{ margin: '4px 0 20px' }}>You can skip all of this. The usual settings are already filled in.</p>

                            {!form.freeStream && (
                                <NumberField id="up-gate" label="Song tokens needed to keep listening" min={1}
                                    value={Math.max(1, form.playGateThreshold)}
                                    onChange={playGateThreshold => setForm(f => ({ ...f, playGateThreshold }))} />
                            )}
                            <NumberField id="up-premium" label="Song tokens needed for extras" min={0}
                                value={form.premiumThreshold}
                                onChange={premiumThreshold => setForm(f => ({ ...f, premiumThreshold }))}
                                hint="For things like stems, remixes and behind-the-scenes." />

                            <div className="form-group">
                                <label className="form-label" htmlFor="up-ticker">Short name for your song token</label>
                                <input id="up-ticker" type="text" className="form-input"
                                    value={form.ticker}
                                    onChange={e => setForm({ ...form, ticker: e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 10) })}
                                    placeholder={autoTicker}
                                    maxLength={10} />
                                <p className="form-hint">Up to 10 letters or numbers. Leave it empty to use {autoTicker}.</p>
                            </div>
                            <NumberField id="up-supply" label="How many song tokens to make" min={1000} max={100_000_000}
                                value={form.tokenSupply}
                                onChange={tokenSupply => setForm(f => ({ ...f, tokenSupply }))} />
                            <NumberField id="up-pct" label="Percent of tokens to put on sale" min={1} max={50}
                                value={form.poolPct}
                                onChange={poolPct => setForm(f => ({ ...f, poolPct }))} />

                            <NumberField id="up-resale" label="Your cut when it's resold (%)" min={0} max={MAX_ROYALTY_PCT} decimals
                                value={form.secondaryRoyaltyPct}
                                onChange={secondaryRoyaltyPct => setForm(f => ({ ...f, secondaryRoyaltyPct }))}
                                hint="Paid to you each time this song or its collectibles are resold. Most artists choose 5 to 10." />

                            <div className="form-group">
                                <label className="form-label">How earnings are shared (%)</label>
                                <div className="split-grid">
                                    {([['artist', 'You'], ['tokenHolders', 'Token holders'], ['collaborators', 'Collaborators'], ['platform', 'qRougee']] as const).map(([k, label]) => (
                                        <div className="split-item" key={k}>
                                            <label className="text-xs" htmlFor={`up-split-${k}`}>{label}</label>
                                            <input id={`up-split-${k}`} type="number" className="form-input" min={0} max={100}
                                                value={form.royaltySplit[k]}
                                                onChange={e => updateSplit(k, parseInt(e.target.value) || 0)} />
                                        </div>
                                    ))}
                                </div>
                                {splitTotal !== 100 && <p className="form-hint" style={{ color: '#f87171' }}>These add up to {splitTotal}. They need to add up to 100.</p>}
                            </div>

                            <div className="form-group">
                                <label className="form-label" htmlFor="up-credits">Credits</label>
                                <input id="up-credits" type="text" className="form-input" placeholder="Producer, featured artist…"
                                    value={form.collaborators} onChange={e => setForm({ ...form, collaborators: e.target.value })} />
                            </div>

                            <div className="form-group">
                                <label className="form-label">Pay collaborators automatically</label>
                                <p className="form-hint" style={{ margin: '0 0 10px' }}>
                                    Splits your resale cut between people for you. Add everyone who gets paid, yourself included. Costs {FEE_SPLITTER} XRGE more.
                                </p>
                                {form.royaltyPayees.map((p, i) => (
                                    <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
                                        <input
                                            className="form-input"
                                            placeholder="Wallet address (rouge1…)"
                                            aria-label="Wallet address"
                                            value={p.address}
                                            onChange={e => updatePayee(i, { address: e.target.value })}
                                            style={{ flex: '1 1 100%' }}
                                        />
                                        <input
                                            className="form-input"
                                            placeholder="Name"
                                            aria-label="Name"
                                            value={p.name || ''}
                                            onChange={e => updatePayee(i, { name: e.target.value })}
                                            style={{ flex: 1, minWidth: 0 }}
                                        />
                                        <input
                                            type="number"
                                            className="form-input"
                                            aria-label="Percent"
                                            min={0}
                                            max={100}
                                            value={p.pct}
                                            onChange={e => updatePayee(i, { pct: parseInt(e.target.value) || 0 })}
                                            style={{ width: 80 }}
                                        />
                                        <button
                                            type="button"
                                            className="btn btn-secondary"
                                            onClick={() => removePayee(i)}
                                            style={{ padding: '6px 12px' }}
                                            aria-label="Remove this person"
                                        >
                                            <Trash2 size={14} />
                                        </button>
                                    </div>
                                ))}
                                {form.royaltyPayees.length > 0 && payeesTotal !== 100 && (
                                    <p className="form-hint" style={{ color: '#f87171', marginBottom: 8 }}>These add up to {payeesTotal}%. They need to add up to 100%.</p>
                                )}
                                <button type="button" className="btn btn-secondary" onClick={addPayee}>Add a person</button>
                            </div>

                            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer', marginBottom: 16 }}>
                                <input type="checkbox" checked={form.collectibleEnabled}
                                    onChange={e => setForm({ ...form, collectibleEnabled: e.target.checked })}
                                    style={{ width: 20, height: 20, marginTop: 2, flexShrink: 0 }} />
                                <span>
                                    <span style={{ display: 'block', fontWeight: 500 }}>Sell your cover art as a collectible</span>
                                    <span className="form-hint">Fans can buy a copy of the cover to own. Costs {FEE_COLLECTION} XRGE more.</span>
                                </span>
                            </label>

                            {form.collectibleEnabled && (
                                <>
                                    <NumberField id="up-col-price" label="Price of each copy (XRGE)" min={0} decimals
                                        value={form.collectibleMintPrice}
                                        onChange={collectibleMintPrice => setForm(f => ({ ...f, collectibleMintPrice }))} />
                                    <NumberField id="up-col-max" label="How many copies can be sold" min={0}
                                        value={form.collectibleMaxSupply}
                                        onChange={collectibleMaxSupply => setForm(f => ({ ...f, collectibleMaxSupply }))}
                                        hint={nativeLock ? `0 means ${LOCKED_DEFAULT_MAX_SUPPLY.toLocaleString()}.` : '0 means no limit.'} />
                                    {lockedPreview && (
                                        <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 16 }}>
                                            <img src={lockedPreview.uri} alt="The picture fans will own"
                                                style={{ width: 96, height: 96, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--border)' }} />
                                            <p className="text-xs text-muted" style={{ margin: 0 }}>
                                                This is the exact picture that's saved forever. Your full-size cover is kept too.
                                            </p>
                                        </div>
                                    )}
                                    {lockedPreviewError && (
                                        <p className="text-xs" role="alert" style={{ color: '#f87171', marginBottom: 12 }}>{lockedPreviewError}</p>
                                    )}
                                    <label style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, cursor: 'pointer' }}>
                                        <input type="checkbox" checked={form.collectibleTokenGate}
                                            onChange={e => setForm({ ...form, collectibleTokenGate: e.target.checked })}
                                            style={{ width: 20, height: 20, flexShrink: 0 }} />
                                        <span>Discount for people who hold your song token</span>
                                    </label>
                                    {form.collectibleTokenGate && (
                                        <NumberField id="up-col-off" label="Discount (%)" min={0} max={100}
                                            value={form.collectibleDiscountPct}
                                            onChange={collectibleDiscountPct => setForm(f => ({ ...f, collectibleDiscountPct }))}
                                            hint="100 means free for them." />
                                    )}
                                </>
                            )}
                        </details>
                    </>
                )}

                {/* ── Step 3: Release ───────────────────────── */}
                {step === 2 && (
                    <>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 20 }}>
                            {coverPreviewUrl
                                ? <img src={coverPreviewUrl} alt="" style={{ width: 84, height: 84, objectFit: 'cover', borderRadius: 'var(--radius)', flexShrink: 0 }} />
                                : <div style={{ width: 84, height: 84, borderRadius: 'var(--radius)', background: 'var(--bg-secondary)', display: 'grid', placeItems: 'center', flexShrink: 0 }}><Music /></div>}
                            <div style={{ minWidth: 0 }}>
                                <h3 style={{ margin: 0, overflowWrap: 'anywhere' }}>{form.title}</h3>
                                <p className="text-muted" style={{ margin: '2px 0 0', overflowWrap: 'anywhere' }}>{form.artist}</p>
                                <p className="text-sm text-muted" style={{ margin: '4px 0 0' }}>
                                    {form.freeStream ? 'Free for everyone' : '3 free plays, then supporters'}
                                </p>
                            </div>
                        </div>

                        <div className="chain-info release-cost" style={{ marginTop: 0, marginBottom: 16 }}>
                            <div className="chain-info-row">
                                <span className="chain-info-label">Release fee</span>
                                <span className="chain-info-value">{cost.fees.toLocaleString()} XRGE</span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">To start token sales</span>
                                <span className="chain-info-value">{cost.pool.toLocaleString()} XRGE</span>
                            </div>
                            <div className="chain-info-row">
                                <strong>Total</strong>
                                <span className="chain-info-value"><strong>{cost.total.toLocaleString()} XRGE</strong></span>
                            </div>
                            <div className="chain-info-row">
                                <span className="chain-info-label">You have</span>
                                <span className="chain-info-value">{balance} XRGE</span>
                            </div>
                        </div>

                        {short > 0 && !isMinting && (
                            <div role="alert" style={{ textAlign: 'center', marginBottom: 14 }}>
                                <p style={{ color: '#f87171', marginBottom: 6 }}>
                                    You need {short.toLocaleString()} more XRGE
                                    {shownBalance >= cost.fees + MIN_POOL_XRGE ? `, or go back and start sales with less (${MIN_POOL_XRGE} minimum).` : '.'}
                                </p>
                                {onMainnet && <Link to="/apply" className="btn btn-secondary">Apply for free XRGE</Link>}
                            </div>
                        )}

                        {(!payeesValid || splitTotal !== 100) && (
                            <p role="alert" style={{ color: '#f87171', textAlign: 'center', marginBottom: 12 }}>
                                Go back to More options: the shares there need to add up to 100, and everyone needs a wallet address.
                            </p>
                        )}
                        <p className="text-sm text-muted" style={{ textAlign: 'center', marginBottom: 12 }}>
                            Releases are permanent. You can't edit or delete a song afterwards.
                        </p>
                        <button
                            className="btn btn-primary"
                            disabled={isMinting || !payeesValid || splitTotal !== 100}
                            onClick={handlePublish}
                            style={{ width: '100%', padding: '14px 20px' }}
                        >
                            {isMinting ? <><Loader size={16} className="spin" /> {mintStep}</> : <><Send size={16} /> Release song</>}
                        </button>
                        <p className="text-xs text-muted" style={{ textAlign: 'center', marginTop: 8 }}>
                            By releasing, you confirm this is your music.
                        </p>

                        <details className="more-options">
                            <summary>Technical details</summary>
                            <div className="chain-info" style={{ marginTop: 8 }}>
                                {([
                                    ['Network', `RougeChain ${getNetwork().label}`],
                                    ['What you get', '1-of-1 master NFT in your wallet'],
                                    ['Song token', `${form.ticker || autoTicker}, ${form.tokenSupply.toLocaleString()} made`],
                                    ['On sale', `${poolTokens.toLocaleString()} tokens + ${cost.pool.toLocaleString()} XRGE`],
                                    ['First price', `${firstPriceText} per token`],
                                    ['Resale royalty', `${form.secondaryRoyaltyPct}%`],
                                    ['Transactions', `createCollection + mint + createToken + createPool${form.collectibleEnabled ? ' + collectible' : ''}`],
                                    ['Signature', 'ML-DSA-65 (post-quantum)'],
                                ] as const).map(([k, v]) => (
                                    <div className="chain-info-row" key={k}>
                                        <span className="chain-info-label">{k}</span>
                                        <span className="chain-info-value">{v}</span>
                                    </div>
                                ))}
                            </div>
                        </details>
                    </>
                )}

                {/* ── Navigation ─────────────────────────────── */}
                <div className="wizard-nav">
                    {step > 0 && (
                        <button className="btn btn-secondary" disabled={isMinting} onClick={() => setStep(s => s - 1)}>
                            <ChevronLeft size={16} /> Back
                        </button>
                    )}
                    <div style={{ flex: 1 }} />
                    {step < LAST_STEP && (
                        <button
                            className="btn btn-primary"
                            disabled={!canProceed()}
                            onClick={() => { setStep(s => s + 1); topRef.current?.scrollIntoView({ block: 'start' }); }}
                        >
                            Next <ChevronRight size={16} />
                        </button>
                    )}
                </div>
                {step === 0 && missingFirst.length > 0 && (
                    <p className="text-sm text-muted" style={{ textAlign: 'right', marginTop: 8 }}>
                        Still needed: {missingFirst.join(', ')}
                    </p>
                )}
                {step === 1 && !canProceed() && (
                    <p role="alert" className="text-sm" style={{ color: '#f87171', textAlign: 'right', marginTop: 8 }}>
                        Check More options: shares need to add up to 100, and everyone needs a wallet address.
                    </p>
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
                        <h3 style={{ marginBottom: 8 }}>Releasing your song</h3>
                        <p className="text-muted" style={{ marginBottom: 20, fontSize: '0.875rem' }}>{mintStep}<br />Keep this page open. It takes about a minute.</p>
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
