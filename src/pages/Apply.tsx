import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle, Loader } from 'lucide-react';
import { useWallet } from '../hooks/useWallet';
import { Term } from '../components/Onboarding';
import { LIMITS, checkApplication } from '../utils/grants';
import { applyForXrge } from '../utils/grantsClient';

const sentKey = (address: string) => `qrougee:applied:${address}`;

function alreadySent(address: string | null): boolean {
    try { return !!address && localStorage.getItem(sentKey(address)) === '1'; } catch { return false; }
}

export default function Apply() {
    const { isConnected, address, walletKeys, isExtensionWallet } = useWallet();
    const [form, setForm] = useState({ name: '', link: '', contact: '', about: '' });
    const [mine, setMine] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [sentFor, setSentFor] = useState<string | null>(null);
    const sent = (!!address && sentFor === address) || alreadySent(address);
    const set = (k: keyof typeof form) => (e: { target: { value: string } }) => { setError(''); setForm(f => ({ ...f, [k]: e.target.value })); };

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!walletKeys || !address || busy) return;
        const checked = checkApplication(form);
        if (!checked.ok) { setError(checked.error); return; }
        if (!mine) { setError('Tick the box to confirm this is your music.'); return; }
        setBusy(true);
        setError('');
        try {
            await applyForXrge({ publicKey: walletKeys.publicKey, walletKeys, isExtension: isExtensionWallet }, checked.fields);
            try { localStorage.setItem(sentKey(address), '1'); } catch { /* private mode */ }
            setSentFor(address);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
        } finally {
            setBusy(false);
        }
    };

    if (sent) {
        return (
            <div className="page-container">
                <div className="mint-success">
                    <CheckCircle />
                    <h3>Application sent</h3>
                    <p className="text-muted" style={{ marginBottom: 20 }}>
                        We'll listen to your music. If you're approved, the XRGE shows up in your wallet.
                    </p>
                    <Link to="/" className="btn btn-primary">Listen to music</Link>
                </div>
            </div>
        );
    }

    return (
        <div className="page-container">
            <h1 style={{ marginBottom: 8 }}>Release your first song free</h1>
            <p className="text-muted" style={{ marginBottom: 24, maxWidth: 600 }}>
                Releasing a song uses <Term k="xrge" />, the coin qRougee runs on. New artist without any?
                Tell us about your music. If you're approved, we send you enough for your first song.
            </p>

            {!isConnected ? (
                <div className="chain-info" style={{ maxWidth: 600, marginTop: 0 }}>
                    <p style={{ marginBottom: 14 }}>
                        First you need a wallet, so there's somewhere to send it. It's free, takes a few seconds and doesn't need an email.
                    </p>
                    <Link to="/wallet" className="btn btn-primary">Get a wallet</Link>
                </div>
            ) : (
                <form onSubmit={submit} style={{ maxWidth: 600 }}>
                    <div className="form-group">
                        <label className="form-label" htmlFor="ap-name">Artist name</label>
                        <input id="ap-name" className="form-input" maxLength={LIMITS.name} value={form.name} onChange={set('name')} autoComplete="nickname" />
                    </div>
                    <div className="form-group">
                        <label className="form-label" htmlFor="ap-link">Link to your music</label>
                        <input id="ap-link" className="form-input" maxLength={LIMITS.link} value={form.link} onChange={set('link')}
                            placeholder="soundcloud.com/yourname" inputMode="url" autoCapitalize="none" autoCorrect="off" />
                        <p className="form-hint">SoundCloud, YouTube, Spotify, Bandcamp or anywhere we can listen.</p>
                    </div>
                    <div className="form-group">
                        <label className="form-label" htmlFor="ap-contact">How can we reach you?</label>
                        <input id="ap-contact" className="form-input" maxLength={LIMITS.contact} value={form.contact} onChange={set('contact')}
                            placeholder="Email or @username" autoCapitalize="none" autoCorrect="off" />
                        <p className="form-hint">Only the qRougee team sees this.</p>
                    </div>
                    <div className="form-group">
                        <label className="form-label" htmlFor="ap-about">Tell us about your music (optional)</label>
                        <textarea id="ap-about" className="form-input" rows={4} maxLength={LIMITS.about} value={form.about} onChange={set('about')} />
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, marginBottom: 12, cursor: 'pointer' }}>
                        <input type="checkbox" checked={mine} onChange={e => { setError(''); setMine(e.target.checked); }} style={{ width: 20, height: 20, flexShrink: 0 }} />
                        <span>I made this music, or I have the rights to it.</span>
                    </label>
                    {error && <p role="alert" style={{ color: '#f87171', marginBottom: 12 }}>{error}</p>}
                    <button type="submit" className="btn btn-primary" disabled={busy} style={{ width: '100%', padding: '14px 20px' }}>
                        {busy ? <><Loader size={16} className="spin" /> Sending…</> : 'Send application'}
                    </button>
                    <p className="form-hint" style={{ textAlign: 'center', marginTop: 10 }}>One application per artist. Not everyone is approved.</p>
                </form>
            )}
        </div>
    );
}
