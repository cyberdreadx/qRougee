/* eslint-disable react-refresh/only-export-components */
import {
    createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState,
    type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { Headphones, KeyRound, Gem, Sparkles, X, ChevronRight, ChevronLeft, ShieldAlert } from 'lucide-react';

/* ------------------------------------------------------------------
   Beginner onboarding for people new to crypto:
   - WelcomeSheet: a short first-launch intro (what a wallet is, why the
     recovery phrase matters, what you can do here).
   - CoachMarks: one-time tips that point at real buttons. Any element
     with data-tip="<id>" gets the tip from TIPS the first time it shows.
   - <Term>: a dotted-underline word; tap it for a plain-English meaning.
   - HelpSheet: the whole glossary, plus "show tips again".
   ------------------------------------------------------------------ */

const STORE_KEY = 'qrougee:onboarding';

interface Saved { welcomed: boolean; seen: string[]; off: boolean }

function load(): Saved {
    try {
        const raw = localStorage.getItem(STORE_KEY);
        if (raw) {
            const v = JSON.parse(raw) as Partial<Saved>;
            return { welcomed: !!v.welcomed, seen: Array.isArray(v.seen) ? v.seen : [], off: !!v.off };
        }
    } catch { /* storage blocked: fall through to defaults */ }
    return { welcomed: false, seen: [], off: false };
}

function save(s: Saved) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch { /* ignore */ }
}

/* ---------------- Glossary ---------------- */

export const GLOSSARY = {
    wallet: {
        term: 'Wallet',
        body: 'Your account on qRougee. Instead of an email and password, it is a pair of keys that only you hold. It stores your XRGE, song tokens and NFTs.',
    },
    address: {
        term: 'Address',
        body: 'Your wallet\'s public name, like an account number. It is safe to share: people need it to send you XRGE.',
    },
    seed: {
        term: 'Recovery phrase',
        body: '24 words that can rebuild your wallet on any device. Whoever has them controls your wallet. Write them on paper, keep them offline, and never type them into a chat, email or a site you don\'t trust. qRougee will never ask you for them.',
    },
    keystore: {
        term: 'Keystore file',
        body: 'A password-locked backup of your wallet keys, saved as a file. Import it later with the same password to get your wallet back.',
    },
    xrge: {
        term: 'XRGE',
        body: 'The coin of RougeChain. You use it to buy song tokens and NFTs, tip artists and pay small network fees.',
    },
    nft: {
        term: 'NFT',
        body: 'A one-of-a-kind item recorded on the blockchain. On qRougee each released song is an NFT, which proves who made it and who owns it.',
    },
    mint: {
        term: 'Mint',
        body: 'To publish something on the blockchain. Minting a track uploads it and creates its NFT under your wallet.',
    },
    songToken: {
        term: 'Song token',
        body: 'A coin made for a single track. Fans buy it to back the artist and can sell it later. Its price moves with demand, so it can go down as well as up.',
    },
    royalties: {
        term: 'Royalties',
        body: 'A share of every resale or trade that flows back to the artist (and anyone they split with), paid out automatically by the chain.',
    },
    network: {
        term: 'Mainnet / Testnet',
        body: 'Mainnet is the real network where XRGE has value. Testnet is a practice copy with free coins that are worth nothing: a safe place to try things.',
    },
    faucet: {
        term: 'Faucet',
        body: 'Hands out free Testnet XRGE so you can practise. It only works on Testnet.',
    },
    fee: {
        term: 'Network fee',
        body: 'A tiny amount of XRGE paid to the network to record your action (a send, a mint, a trade) on the blockchain.',
    },
    pool: {
        term: 'Liquidity pool',
        body: 'A shared pot of XRGE and a song token that lets anyone swap between them at any time. Bigger trades move the price more; that price change is called slippage.',
    },
    extension: {
        term: 'Wallet extension',
        body: 'The RougeChain Wallet browser add-on. It keeps your keys outside the website and asks you to approve each action.',
    },
} as const;

export type GlossaryKey = keyof typeof GLOSSARY;

/* ---------------- Coach-mark tips ---------------- */

const TIPS: Record<string, { title: string; body: string }> = {
    'home-play': {
        title: 'Listening is free',
        body: 'Every song here lives on RougeChain. Press play, no wallet needed.',
    },
    'wallet-new': {
        title: 'New to crypto? Pick this',
        body: 'Creates a wallet right here. You\'ll get a 24-word recovery phrase: write it on paper and never share it. Anyone with those words controls the wallet.',
    },
    'wallet-seed': {
        title: 'Already have a wallet?',
        body: 'Type your 24 words here to bring it back. Only enter them on music.rougee.app or the official RougeChain Wallet, never in a chat or DM.',
    },
    'wallet-faucet': {
        title: 'Free test coins',
        body: 'You\'re on Testnet: tap Faucet for free XRGE to practise with.',
    },
    'wallet-send': {
        title: 'Sending XRGE',
        body: 'Paste the other person\'s address and the amount. Double-check the address: blockchain payments can\'t be undone.',
    },
    'wallet-network': {
        title: 'Practice mode',
        body: 'Switch to Testnet to try everything with free coins that have no real value.',
    },
    'track-buy': {
        title: 'Back this artist',
        body: 'This track has its own song token. Buying it supports the artist; the price can rise or fall with demand.',
    },
    'track-tip': {
        title: 'Tip the artist',
        body: 'Sends XRGE straight to the artist\'s wallet. No middleman takes a cut.',
    },
    'trade-swap': {
        title: 'Swapping tokens',
        body: 'Trade XRGE for song tokens and back. Start small: large trades move the price more.',
    },
    'nav-wallet': {
        title: 'Start here: your wallet',
        body: 'On qRougee your wallet is your account. No email, no password. Make one in a few seconds when you want to collect, tip or release a song.',
    },
    'nav-mint': {
        title: 'Share your music',
        body: 'Upload a song to release it here. It stays yours. You\'ll need a wallet first.',
    },
};

/* ---------------- Context ---------------- */

interface OnboardingApi {
    openWelcome: () => void;
    openHelp: () => void;
    resetTips: () => void;
}

const Ctx = createContext<OnboardingApi>({ openWelcome: () => {}, openHelp: () => {}, resetTips: () => {} });
export const useOnboarding = () => useContext(Ctx);

export function OnboardingProvider({ children }: { children: ReactNode }) {
    const [saved, setSaved] = useState<Saved>(load);
    const [welcomeOpen, setWelcomeOpen] = useState(() => !load().welcomed && !isBot());
    const [helpOpen, setHelpOpen] = useState(false);
    const { pathname } = useLocation();

    const update = useCallback((fn: (s: Saved) => Saved) => {
        setSaved(prev => { const next = fn(prev); save(next); return next; });
    }, []);

    const api = useMemo<OnboardingApi>(() => ({
        openWelcome: () => setWelcomeOpen(true),
        openHelp: () => setHelpOpen(true),
        resetTips: () => update(s => ({ ...s, seen: [], off: false })),
    }), [update]);

    const closeWelcome = useCallback((skipTips: boolean) => {
        setWelcomeOpen(false);
        update(s => ({ ...s, welcomed: true, off: skipTips ? true : s.off }));
    }, [update]);

    return (
        <Ctx.Provider value={api}>
            {children}
            {welcomeOpen && <WelcomeSheet onClose={closeWelcome} />}
            {helpOpen && (
                <HelpSheet
                    onClose={() => setHelpOpen(false)}
                    onReplay={() => { setHelpOpen(false); update(s => ({ ...s, seen: [], off: false })); setWelcomeOpen(true); }}
                    onResetTips={() => { setHelpOpen(false); update(s => ({ ...s, seen: [], off: false })); }}
                />
            )}
            {!welcomeOpen && !helpOpen && !saved.off && (
                <CoachMarks
                    key={pathname}
                    seen={saved.seen}
                    onSeen={id => update(s => ({ ...s, seen: [...s.seen, id] }))}
                    onOff={() => update(s => ({ ...s, off: true }))}
                />
            )}
        </Ctx.Provider>
    );
}

function isBot() {
    return typeof navigator !== 'undefined' && /bot|crawler|spider|headless|lighthouse/i.test(navigator.userAgent);
}

/* ---------------- Sheet shell ---------------- */

function Sheet({ onClose, label, children }: { onClose: () => void; label: string; children: ReactNode }) {
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        const prev = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
    }, [onClose]);

    return createPortal(
        <div className="qr-sheet-backdrop" onClick={onClose}>
            <div className="qr-sheet" role="dialog" aria-modal="true" aria-label={label} onClick={e => e.stopPropagation()}>
                <div className="qr-sheet-grabber" />
                <button className="qr-sheet-close" onClick={onClose} aria-label="Close"><X size={18} /></button>
                {children}
            </div>
        </div>,
        document.body,
    );
}

/* ---------------- Welcome ---------------- */

const SLIDES = [
    {
        icon: Headphones,
        title: 'Welcome to qRougee',
        body: <>Music that lives on the blockchain. Listen to every track for free. No sign-up, no ads.</>,
    },
    {
        icon: KeyRound,
        title: 'Your wallet is your account',
        body: <>Instead of an email and password you get a <b>wallet</b>: keys that only you hold. Creating one takes a tap.</>,
        warn: <>You'll get a <b>24-word recovery phrase</b>. It's the master key: write it on paper, keep it offline and never share it. qRougee will never ask for it.</>,
    },
    {
        icon: Gem,
        title: 'Own and support music',
        body: <>Artists release songs as <b>NFTs</b> and can launch <b>song tokens</b>. Fans collect, tip and trade them with <b>XRGE</b>, RougeChain's coin.</>,
    },
    {
        icon: Sparkles,
        title: 'Learn as you go',
        body: <>Small tips point things out the first time you see them. Tap any <span className="qr-term" style={{ cursor: 'default' }}>dotted word</span> for a plain-English meaning. It's all under <b>New to crypto?</b> in the menu.</>,
    },
];

function WelcomeSheet({ onClose }: { onClose: (skipTips: boolean) => void }) {
    const [i, setI] = useState(0);
    const s = SLIDES[i];
    const Icon = s.icon;
    const last = i === SLIDES.length - 1;

    return (
        <Sheet onClose={() => onClose(false)} label="Welcome to qRougee">
            <div className="qr-welcome" key={i}>
                <div className="qr-welcome-icon"><Icon size={30} /></div>
                <h2>{s.title}</h2>
                <p>{s.body}</p>
                {s.warn && (
                    <div className="qr-warn"><ShieldAlert size={18} /><span>{s.warn}</span></div>
                )}
            </div>
            <div className="qr-dots" aria-hidden>
                {SLIDES.map((_, k) => <span key={k} className={k === i ? 'on' : ''} />)}
            </div>
            <div className="qr-sheet-actions">
                {i > 0
                    ? <button className="btn btn-secondary" onClick={() => setI(i - 1)}><ChevronLeft size={16} /> Back</button>
                    : <button className="btn btn-ghost" onClick={() => onClose(true)}>I know crypto</button>}
                {last
                    ? <button className="btn btn-primary" onClick={() => onClose(false)}>Start listening</button>
                    : <button className="btn btn-primary" onClick={() => setI(i + 1)}>Next <ChevronRight size={16} /></button>}
            </div>
        </Sheet>
    );
}

/* ---------------- Help / glossary ---------------- */

function HelpSheet({ onClose, onReplay, onResetTips }: { onClose: () => void; onReplay: () => void; onResetTips: () => void }) {
    return (
        <Sheet onClose={onClose} label="Crypto basics">
            <h2 style={{ margin: '4px 0 4px' }}>Crypto basics</h2>
            <p className="text-muted" style={{ fontSize: '0.9rem', marginBottom: 14 }}>
                The words you'll see around qRougee, in plain English.
            </p>
            <div className="qr-warn" style={{ marginBottom: 14 }}>
                <ShieldAlert size={18} />
                <span>Never share your recovery phrase or private key. Nobody from qRougee or RougeChain will ever ask for it.</span>
            </div>
            <dl className="qr-glossary">
                {Object.values(GLOSSARY).map(g => (
                    <div key={g.term}>
                        <dt>{g.term}</dt>
                        <dd>{g.body}</dd>
                    </div>
                ))}
            </dl>
            <div className="qr-sheet-actions">
                <button className="btn btn-secondary" onClick={onReplay}>Replay intro</button>
                <button className="btn btn-primary" onClick={onResetTips}>Show tips again</button>
            </div>
        </Sheet>
    );
}

/* ---------------- Term popover ---------------- */

export function Term({ k, children }: { k: GlossaryKey; children?: ReactNode }) {
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLSpanElement>(null);
    const [pos, setPos] = useState<{ left: number; top: number; below: boolean } | null>(null);
    const g = GLOSSARY[k];

    useLayoutEffect(() => {
        if (!open || !ref.current) return;
        const place = () => {
            const r = ref.current!.getBoundingClientRect();
            const w = Math.min(300, window.innerWidth - 24);
            const left = Math.max(12, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 12));
            const below = r.bottom + 170 < window.innerHeight;
            setPos({ left, top: below ? r.bottom + 8 : r.top - 8, below });
        };
        place();
        const close = (e: Event) => {
            if (e.type === 'scroll' || !(e.target instanceof Node) || !ref.current?.contains(e.target)) setOpen(false);
        };
        window.addEventListener('scroll', close, true);
        window.addEventListener('pointerdown', close);
        window.addEventListener('resize', place);
        return () => {
            window.removeEventListener('scroll', close, true);
            window.removeEventListener('pointerdown', close);
            window.removeEventListener('resize', place);
        };
    }, [open]);

    return (
        <>
            <span
                ref={ref}
                role="button"
                tabIndex={0}
                className="qr-term"
                aria-expanded={open}
                onClick={e => { e.preventDefault(); e.stopPropagation(); setOpen(o => !o); }}
                onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setOpen(o => !o); }
                    if (e.key === 'Escape') setOpen(false);
                }}
            >
                {children ?? g.term}
            </span>
            {open && pos && createPortal(
                <div
                    className={`qr-pop${pos.below ? '' : ' above'}`}
                    role="tooltip"
                    style={{ left: pos.left, top: pos.top, width: Math.min(300, window.innerWidth - 24) }}
                >
                    <strong>{g.term}</strong>
                    <span>{g.body}</span>
                </div>,
                document.body,
            )}
        </>
    );
}

/* ---------------- Coach marks ---------------- */

function isShown(el: HTMLElement) {
    if (!el.getClientRects().length) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    if (r.right < 0 || r.left > window.innerWidth) return false;     // off-canvas drawer
    if (r.bottom < 60 || r.top > window.innerHeight - 40) return false; // scrolled away
    // a nav item for the page you're already on has nothing to teach
    if (el.matches('[aria-current="page"]') || el.querySelector('[aria-current="page"]')) return false;
    return !el.closest('[inert], [aria-hidden="true"]');
}

function blocked() {
    // a modal, sheet or open drawer is in front: wait
    return !!document.querySelector('.sidebar-overlay, .qr-sheet-backdrop, [role="dialog"]');
}

function CoachMarks({ seen, onSeen, onOff }: { seen: string[]; onSeen: (id: string) => void; onOff: () => void }) {
    const [target, setTarget] = useState<{ id: string; el: HTMLElement } | null>(null);
    const [rect, setRect] = useState<DOMRect | null>(null);
    const bubbleRef = useRef<HTMLDivElement>(null);
    const [bubbleH, setBubbleH] = useState(140);

    // Look for the next unseen anchor; give each page a moment to settle first.
    // (The provider re-mounts this per route via key, so no reset needed here.)
    useEffect(() => {
        let found = false;
        const scan = () => {
            if (found || blocked()) return;
            // TIPS order is the teaching order (page tips before the general
            // nav ones), so walk it rather than the DOM.
            for (const id of Object.keys(TIPS)) {
                if (seen.includes(id)) continue;
                const el = Array.from(document.querySelectorAll<HTMLElement>(`[data-tip="${id}"]`)).find(isShown);
                if (!el) continue;
                found = true;
                setTarget({ id, el });
                return;
            }
        };
        const start = window.setTimeout(scan, 1200);
        const poll = window.setInterval(scan, 900);
        return () => { window.clearTimeout(start); window.clearInterval(poll); };
    }, [seen]);

    // Keep the bubble glued to its anchor.
    useEffect(() => {
        if (!target) return;
        let raf = 0;
        const tick = () => {
            if (!target.el.isConnected || !isShown(target.el)) { setTarget(null); return; }
            setRect(target.el.getBoundingClientRect());
            if (bubbleRef.current) setBubbleH(bubbleRef.current.offsetHeight);
            raf = requestAnimationFrame(tick);
        };
        tick();
        return () => cancelAnimationFrame(raf);
    }, [target]);

    if (!target || !rect) return null;
    const tip = TIPS[target.id];
    const ringRadius = Math.min(
        (parseFloat(getComputedStyle(target.el).borderTopLeftRadius) || 12) + 6,
        rect.height / 2 + 6,
    );

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = Math.min(300, vw - 24);
    const below = rect.bottom + bubbleH + 20 < vh;
    const top = below ? rect.bottom + 14 : rect.top - bubbleH - 14;
    const left = Math.max(12, Math.min(rect.left + rect.width / 2 - w / 2, vw - w - 12));
    const arrowX = Math.max(18, Math.min(rect.left + rect.width / 2 - left, w - 18));

    return createPortal(
        <>
            <div
                className="qr-coach-ring"
                style={{ left: rect.left - 6, top: rect.top - 6, width: rect.width + 12, height: rect.height + 12, borderRadius: ringRadius }}
                aria-hidden
            />
            <div
                ref={bubbleRef}
                className={`qr-coach${below ? '' : ' above'}`}
                role="status"
                style={{ left, top, width: w, ['--arrow-x' as string]: `${arrowX}px` }}
            >
                <strong>{tip.title}</strong>
                <p>{tip.body}</p>
                <div className="qr-coach-actions">
                    <button className="qr-coach-skip" onClick={() => { onOff(); setTarget(null); }}>Hide tips</button>
                    <button className="btn btn-primary" onClick={() => { onSeen(target.id); setTarget(null); }}>Got it</button>
                </div>
            </div>
        </>,
        document.body,
    );
}
