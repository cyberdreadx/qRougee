/**
 * Where the apps keep the connected wallet, so it's still there next time.
 * (A browser tab forgets it on close; an app that did that would sign people
 * out every time the phone closed it.)
 *
 * The keys are encrypted with a random AES-256 key. That key lives in the iOS
 * Keychain / Android Keystore; only the encrypted text is written to the app's
 * private storage. Neither is any use without the other.
 */
import type { WalletKeys } from '@rougechain/sdk';

const KEY_NAME = 'qrougee.wallet-key';
const FILE = 'wallet.enc';

const keychain = () => import('@capgo/capacitor-native-biometric');
const disk = () => import('@capacitor/filesystem');

const toB64 = (b: Uint8Array) => {
    let s = '';
    for (const x of b) s += String.fromCharCode(x);
    return btoa(s);
};
const fromB64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const aes = (raw: Uint8Array<ArrayBuffer>) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

/** Throws if the phone couldn't store it. */
export async function vaultSet(keys: WalletKeys): Promise<void> {
    const [{ NativeBiometric }, { Filesystem, Directory, Encoding }] = await Promise.all([keychain(), disk()]);
    // Reuse the key: replacing it and then failing to write would lock out the saved wallet.
    const saved = await NativeBiometric.getData({ key: KEY_NAME }).then(d => d.value, () => '');
    const raw = saved ? fromB64(saved) : crypto.getRandomValues(new Uint8Array(32));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aes(raw), new TextEncoder().encode(JSON.stringify(keys)));
    if (!saved) await NativeBiometric.setData({ key: KEY_NAME, value: toB64(raw) });
    await Filesystem.writeFile({
        path: FILE, directory: Directory.Library, encoding: Encoding.UTF8,
        data: JSON.stringify({ iv: toB64(iv), ct: toB64(new Uint8Array(ct)) }),
    });
}

/** The saved wallet, or null when there isn't one. */
export async function vaultGet(): Promise<WalletKeys | null> {
    const [{ NativeBiometric }, { Filesystem, Directory, Encoding }] = await Promise.all([keychain(), disk()]);
    let text: string;
    try {
        const { data } = await Filesystem.readFile({ path: FILE, directory: Directory.Library, encoding: Encoding.UTF8 });
        text = String(data);
    } catch {
        return null; // never saved, or disconnected
    }
    const { value } = await NativeBiometric.getData({ key: KEY_NAME });
    const { iv, ct } = JSON.parse(text) as { iv: string; ct: string };
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, await aes(fromB64(value)), fromB64(ct));
    const keys = JSON.parse(new TextDecoder().decode(pt)) as WalletKeys;
    return keys.publicKey ? keys : null;
}

export async function vaultClear(): Promise<void> {
    const [{ NativeBiometric }, { Filesystem, Directory }] = await Promise.all([keychain(), disk()]);
    await Promise.allSettled([
        NativeBiometric.deleteData({ key: KEY_NAME }),
        Filesystem.deleteFile({ path: FILE, directory: Directory.Library }),
    ]);
}
