/** One-time setup when running as an app. */
import { SplashScreen } from '@capacitor/splash-screen';
import { Keyboard } from '@capacitor/keyboard';
import { SystemBars, SystemBarsStyle } from '@capacitor/core';
import { App } from '@capacitor/app';
import { nativePlatform } from './platform';

export function startNative(): void {
    const root = document.documentElement;
    root.dataset.app = nativePlatform;

    // Clock and battery: light on the dark theme, dark on the light one.
    const syncBars = () => {
        const style = root.dataset.theme === 'light' ? SystemBarsStyle.Light : SystemBarsStyle.Dark;
        SystemBars.setStyle({ style }).catch(() => {});
    };
    new MutationObserver(syncBars).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    syncBars();

    // The floating bars get out of the way while typing.
    void Keyboard.addListener('keyboardWillShow', () => root.toggleAttribute('data-kb-open', true));
    void Keyboard.addListener('keyboardWillHide', () => root.toggleAttribute('data-kb-open', false));

    if (nativePlatform === 'android') {
        void App.addListener('backButton', ({ canGoBack }) => {
            // At the start: leave without closing, so music keeps playing.
            if (canGoBack) window.history.back();
            else void App.minimizeApp();
        });
    }
    requestAnimationFrame(() => { SplashScreen.hide({ fadeOutDuration: 250 }).catch(() => {}); });
}
