import type { ElectrobunConfig } from 'electrobun';

import { bunBuildPluginSharedDeps } from './src/bun/bun-build-plugin-shared-deps';
import { E2E_CDP_PORT, E2E_IDENTIFIER } from './src/tests/e2e/e2e-config';

// LAYERZ_E2E=1 makes the build Playwright drives over CDP (src/tests/e2e/fixtures.ts). Only a dev build takes it:
// a release never gets the test identifier or an open debugging port, whatever the environment holds.
// Not a throw: Electrobun answers a config that throws by building its default app.
// Read the way Electrobun's CLI reads it.
const buildEnv = process.argv.find((arg) => arg.startsWith('--env='))?.split('=')[1];
const isE2E = process.env.LAYERZ_E2E === '1' && buildEnv !== 'stable' && buildEnv !== 'canary';
const e2eChromiumFlags = isE2E ? { chromiumFlags: { 'remote-debugging-port': String(E2E_CDP_PORT) } } : {};

export default {
  app: {
    name: 'layerzwallet',
    // E2E builds keep their profile apart from a real wallet's.
    identifier: isE2E ? E2E_IDENTIFIER : 'com.layerzwallet.desktop',
    version: '1.6.2',
    description: 'Layerz Wallet',
  },
  scripts: {
    postBuild: 'scripts/setup-linux-icons.ts',
  },
  build: {
    bun: {
      plugins: [bunBuildPluginSharedDeps],
    },
    // Vite builds to dist/, we copy from there
    copy: {
      'dist/index.html': 'views/mainview/index.html',
      'dist/assets': 'views/mainview/assets',
    },
    // Ignore Vite output in watch mode — HMR handles view rebuilds separately
    watchIgnore: ['dist/**'],
    mac: {
      // WKWebView has no remote automation, so e2e builds render with CEF.
      bundleCEF: isE2E,
      defaultRenderer: isE2E ? 'cef' : 'native',
      ...e2eChromiumFlags,
      // Same Icon Composer asset as mobile iOS (see mobile/app.json).
      icons: '../mobile/assets/appicon.icon',
      // Signing needs ELECTROBUN_DEVELOPER_ID (+ cert in keychain), notarization needs
      // ELECTROBUN_APPLEAPIKEYPATH/ELECTROBUN_APPLEAPIKEY/ELECTROBUN_APPLEAPIISSUER.
      // Gated on env so local/unconfigured builds stay unsigned instead of failing.
      // Wired up in .github/workflows/build.yml; see https://framework.blackboard.sh/electrobun/guides/code-signing/
      codesign: !!process.env.ELECTROBUN_DEVELOPER_ID,
      notarize: !!process.env.ELECTROBUN_APPLEAPIKEYPATH,
    },
    linux: {
      // WebKitGTK is weak for WASM-heavy wallet UI; CEF is recommended on Linux.
      bundleCEF: true,
      defaultRenderer: 'cef',
      ...e2eChromiumFlags,
      icon: '../mobile/assets/images/android_512x512.png',
    },
    win: {
      bundleCEF: false,
      icon: '../mobile/assets/images/favicon.ico',
    },
  },
} satisfies ElectrobunConfig;
