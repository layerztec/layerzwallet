#!/usr/bin/env node
/* global __dirname */
// @utexo/rgb-sdk-rn ships no iOS binaries: its setup script downloads a
// rgb-lib-swift release from GitHub and builds the bindings from it, in the
// SDK's own postinstall. That runs before patch-package, and our patch changes
// that script (Swift 5 mode), so it has to run once more here.
//
// The release went 404 for a while in December 2026 ("RgbLib: rgb-lib iOS
// bindings are not installed" at pod install). Against a repeat: keep a copy
// of the bindings a machine has built once, keyed by the pinned release hash,
// and put it back when the download fails. A machine that never built them
// (every EAS build) is not helped by the copy.

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

if (process.platform !== 'darwin' || process.env.RGB_LIB_SKIP_IOS === '1') process.exit(0);

const sdkRoot = path.join(__dirname, '..', 'node_modules', '@utexo', 'rgb-sdk-rn');
const target = path.join(sdkRoot, 'ios', 'RgbLibBindings');
const pin = JSON.parse(fs.readFileSync(path.join(sdkRoot, 'src', 'bindings', 'rgb-lib', 'manifest.json'), 'utf8'));
const cache = path.join(os.homedir(), 'Library', 'Caches', 'layerzwallet', 'rgb-lib-ios', pin.ios.sha256);

const installedHash = (dir) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).ios.sha256;
  } catch {
    return null;
  }
};
const copy = (from, to) => {
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(to), { recursive: true });
  // cp -R keeps the symlinks inside the frameworks.
  execFileSync('cp', ['-R', from, to], { stdio: 'inherit' });
};

try {
  execFileSync('node', [path.join(sdkRoot, 'scripts', 'setup-rgb-lib-bindings.mjs'), '--optional'], { stdio: 'inherit' });
} catch {
  // Falls through to the cache.
}

if (installedHash(target) === pin.ios.sha256) {
  if (installedHash(cache) !== pin.ios.sha256) {
    copy(target, cache);
    console.log(`[rgb-lib] iOS bindings ${pin.version} saved to ${cache}`);
  }
} else if (installedHash(cache) === pin.ios.sha256) {
  copy(cache, target);
  console.log(`[rgb-lib] iOS bindings ${pin.version} restored from ${cache}`);
} else {
  console.warn(`[rgb-lib] iOS bindings ${pin.version} are missing and there is no local copy; the iOS build will fail at pod install.`);
}
