/**
 * The iPhone / Android apps (Capacitor) run this same code from inside the app.
 * Everything under src/native does nothing on the website.
 */
import { Capacitor } from '@capacitor/core';

export const isNative = Capacitor.isNativePlatform();
export const nativePlatform = Capacitor.getPlatform() as 'ios' | 'android' | 'web';

/** The public site: where shared links point and where the app's server calls go. */
export const SITE = 'https://music.rougee.app';

/** A path on our own server. The app isn't served from it, so it needs the full address. */
export const serverUrl = (path: string) => (isNative ? SITE + path : path);

/** The link to share for the page being viewed. */
export const publicUrl = () =>
    isNative ? SITE + window.location.pathname + window.location.search : window.location.href;

/** Open the share sheet. False when there isn't one, so the caller can copy instead. */
export async function shareLink(title: string, url: string): Promise<boolean> {
    if (isNative) {
        const { Share } = await import('@capacitor/share');
        await Share.share({ title, url, dialogTitle: title }).catch(() => { /* closed */ });
        return true;
    }
    if (!navigator.share) return false;
    await navigator.share({ title, url }).catch(() => { /* closed */ });
    return true;
}

/**
 * Hand a text file to the person. Browsers download it; apps can't, so there
 * the share sheet opens to save it to Files / Drive or send it somewhere.
 */
export async function saveTextFile(name: string, text: string): Promise<void> {
    if (isNative) {
        const [{ Filesystem, Directory, Encoding }, { Share }] = await Promise.all([
            import('@capacitor/filesystem'), import('@capacitor/share'),
        ]);
        const file = { path: name, directory: Directory.Cache };
        const { uri } = await Filesystem.writeFile({ ...file, data: text, encoding: Encoding.UTF8 });
        try {
            await Share.share({ title: name, files: [uri], dialogTitle: 'Save your backup' });
        } catch (e) {
            throw new Error("The backup wasn't saved. Try again and pick where to keep it.", { cause: e });
        }
        return;
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}
