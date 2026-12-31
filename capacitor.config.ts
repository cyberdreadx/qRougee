import type { CapacitorConfig } from '@capacitor/cli';

const plugins = [
  '@capacitor/app',
  '@capacitor/filesystem',
  '@capacitor/keyboard',
  '@capacitor/share',
  '@capacitor/splash-screen',
  '@capgo/capacitor-native-biometric',
  '@capgo/capacitor-updater',
];

/** The iPhone / Android apps: the same build as music.rougee.app, bundled inside. */
const config: CapacitorConfig = {
  appId: 'com.rougee.music',
  appName: 'qRougee',
  webDir: 'dist',
  backgroundColor: '#000000',
  ios: {
    // Our CSS handles the notch / home indicator via env(safe-area-inset-*).
    contentInset: 'never',
    includePlugins: plugins,
  },
  android: {
    backgroundColor: '#000000',
    // Android's web view has no lock screen controls of its own (native/mediaControls.ts).
    includePlugins: [...plugins, '@capgo/capacitor-media-session'],
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: false, // hidden once the first screen has painted
      backgroundColor: '#000000',
      showSpinner: false,
    },
    SystemBars: {
      insetsHandling: 'css',
      initialViewportFitValueHint: 'cover',
    },
    CapacitorUpdater: {
      // Updates come from music.rougee.app and are driven by src/native/appUpdate.ts,
      // so the plugin's own checks and its reports to Capgo's servers are off.
      autoUpdate: false,
      updateUrl: '',
      statsUrl: '',
      channelUrl: '',
      // We compare commit times instead, so keep the plugin's version floor out of the way.
      version: '0.0.1',
      // Back to the previous version if a new one hasn't started by then.
      appReadyTimeout: 20000,
    },
  },
};

export default config;
