import { useCallback, useState } from 'react';
import { ExternalLink, Loader, Trash2 } from 'lucide-react';
import { useWallet } from '../hooks/useWallet';
import { useRougeChain } from '../hooks/useRougeChain';
import * as ext from '../utils/extensionSigner';
import { formatAddress } from '../utils/address';
import { getNetworkId } from '../config/network';
import { GRANTS_OWNER, GRANT_XRGE, type Application } from '../utils/grants';
import { listApplications, resolveApplication } from '../utils/grantsClient';

/** The owner's page: listen, then send XRGE or decline. */
export default function Applications() {
    const { address, walletKeys, isExtensionWallet, balance } = useWallet();
    const rc = useRougeChain();
    const [apps, setApps] = useState<Application[] | null>(null);
    const [amount, setAmount] = useState(String(GRANT_XRGE));
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const [note, setNote] = useState('');
    /** Paid, but not marked as approved yet: never offer to pay these again. */
    const [paid, setPaid] = useState<Record<string, true>>({});

    const signer = useCallback(() => ({
        publicKey: walletKeys!.publicKey, walletKeys, isExtension: isExtensionWallet,
    }), [walletKeys, isExtensionWallet]);

    const run = async (id: string, fn: () => Promise<void>) => {
        if (busy) return;
        setBusy(id);
        setError('');
        setNote('');
        try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(''); }
    };

    const load = () => run('load', async () => { setApps(await listApplications(signer())); });

    const mark = async (a: Application, action: 'approved' | 'declined' | 'delete') => {
        await resolveApplication(signer(), a.address, action);
        setApps(list => (list ?? []).flatMap(x => x.address !== a.address ? [x] : action === 'delete' ? [] : [{ ...x, status: action }]));
    };

    const approve = (a: Application) => run(a.address, async () => {
        if (!paid[a.address]) {
            const n = Number(amount);
            if (!Number.isInteger(n) || n < 1) throw new Error('Enter a whole amount of XRGE.');
            if (!window.confirm(`Send ${n.toLocaleString()} XRGE to ${a.name}? This can't be undone.`)) return;
            const opts = { to: a.address, amount: n };
            const r = isExtensionWallet ? await ext.transfer(walletKeys!.publicKey, opts) : await rc.transfer(walletKeys!, opts);
            if (!r.success) throw new Error(r.error || "The XRGE wasn't sent.");
            setPaid(p => ({ ...p, [a.address]: true }));
            setNote(`Sent ${n.toLocaleString()} XRGE to ${a.name}.`);
        }
        try {
            await mark(a, 'approved');
        } catch {
            throw new Error(`The XRGE was sent to ${a.name}, but marking it approved failed. Tap "Mark approved" to finish. It won't send again.`);
        }
    });

    if (!walletKeys || address !== GRANTS_OWNER) {
        return (
            <div className="page-container">
                <div className="empty-state" style={{ paddingTop: 120 }}>
                    <h3>Nothing here</h3>
                    <p>This page is only for the qRougee team.</p>
                </div>
            </div>
        );
    }

    const waiting = (apps ?? []).filter(a => a.status === 'pending');
    const done = (apps ?? []).filter(a => a.status !== 'pending');
    const wrongNetwork = getNetworkId() !== 'mainnet';

    const card = (a: Application) => (
        <div key={a.address} className="chain-info" style={{ marginTop: 0, marginBottom: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 6 }}>
                <strong style={{ overflowWrap: 'anywhere' }}>{a.name}</strong>
                <span className="text-xs text-muted" style={{ whiteSpace: 'nowrap' }}>
                    {a.status === 'pending' ? new Date(a.at).toLocaleDateString() : a.status === 'approved' ? 'Approved' : 'Declined'}
                </span>
            </div>
            <a href={a.link} target="_blank" rel="noopener noreferrer nofollow"
                style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 36, color: 'var(--tint)', overflowWrap: 'anywhere' }}>
                <ExternalLink size={14} style={{ flexShrink: 0 }} /> {a.link.replace(/^https?:\/\/(www\.)?/, '')}
            </a>
            <p className="text-sm" style={{ margin: '4px 0', overflowWrap: 'anywhere' }}>Reach them: {a.contact}</p>
            {a.about && <p className="text-sm text-muted" style={{ margin: '4px 0', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{a.about}</p>}
            <p className="text-xs text-muted" style={{ margin: '4px 0 12px' }}>{formatAddress(a.address)}</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {a.status === 'pending' && (
                    <>
                        <button className="btn btn-primary" disabled={!!busy || (wrongNetwork && !paid[a.address])} onClick={() => approve(a)}>
                            {busy === a.address ? <Loader size={14} className="spin" /> : null}
                            {paid[a.address] ? 'Mark approved' : `Send ${Number(amount).toLocaleString()} XRGE`}
                        </button>
                        {!paid[a.address] && (
                            <button className="btn btn-secondary" disabled={!!busy} onClick={() => run(a.address, () => mark(a, 'declined'))}>Decline</button>
                        )}
                    </>
                )}
                <button className="btn btn-secondary" disabled={!!busy} aria-label={`Delete ${a.name}'s application`}
                    onClick={() => { if (window.confirm(`Delete ${a.name}'s application? They could apply again.`)) run(a.address, () => mark(a, 'delete')); }}>
                    <Trash2 size={14} />
                </button>
            </div>
        </div>
    );

    return (
        <div className="page-container">
            <h1 style={{ marginBottom: 8 }}>Artist applications</h1>
            <p className="text-muted" style={{ marginBottom: 20 }}>Listen, then send XRGE or decline. You have {balance} XRGE.</p>
            <div style={{ maxWidth: 600 }}>
                {wrongNetwork && <p role="alert" style={{ color: '#f87171', marginBottom: 12 }}>You're on Testnet. Switch to Mainnet to send real XRGE.</p>}
                {error && <p role="alert" style={{ color: '#f87171', marginBottom: 12 }}>{error}</p>}
                {note && <p role="status" style={{ color: '#34d399', marginBottom: 12 }}>{note}</p>}
                {!apps ? (
                    <button className="btn btn-primary" onClick={load} disabled={!!busy}>
                        {busy === 'load' ? <><Loader size={14} className="spin" /> Opening…</> : 'Open applications'}
                    </button>
                ) : (
                    <>
                        <div className="form-group">
                            <label className="form-label" htmlFor="gr-amount">XRGE to send each artist</label>
                            <input id="gr-amount" type="number" min={1} step={1} className="form-input" value={amount} onChange={e => setAmount(e.target.value)} />
                        </div>
                        <h3 style={{ marginBottom: 12 }}>Waiting ({waiting.length})</h3>
                        {waiting.length ? waiting.map(card) : <p className="text-muted" style={{ marginBottom: 20 }}>No one's waiting.</p>}
                        {done.length > 0 && <><h3 style={{ margin: '24px 0 12px' }}>Answered ({done.length})</h3>{done.map(card)}</>}
                    </>
                )}
            </div>
        </div>
    );
}
