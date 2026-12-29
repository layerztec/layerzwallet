import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { test as base, chromium, expect, type Page } from '@playwright/test';

import { E2E_CDP_PORT, E2E_HIDE_SECRETS, E2E_IDENTIFIER } from './e2e-config';

/**
 * Desktop e2e drives the real app (Bun process + native window), not a web page:
 * every test starts the `LAYERZ_E2E=1` dev build with a wiped profile and Playwright
 * attaches to its webview over CDP. Build it first with `bun run e2e:build`.
 */

const OS = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'win' : 'linux';
const BUILD_DIR = path.join(__dirname, '../../../build', `dev-${OS}-${process.arch}`);
const LAUNCHER = {
  macos: path.join(BUILD_DIR, 'layerzwallet-dev.app/Contents/MacOS/launcher'),
  linux: path.join(BUILD_DIR, 'layerzwallet-dev/bin/launcher'),
  win: path.join(BUILD_DIR, 'layerzwallet-dev/bin/launcher.exe'),
}[OS];
const CDP_URL = `http://127.0.0.1:${E2E_CDP_PORT}`;
const VIEW_URL = 'views://mainview/';

/** Every place the app keeps state: wallet storage (userData) and the webview profile. */
function profileDirs(): string[] {
  const home = homedir();
  const appData = {
    macos: [path.join(home, 'Library/Application Support')],
    linux: [process.env.XDG_DATA_HOME || path.join(home, '.local/share'), path.join(home, '.cache')],
    win: [process.env.LOCALAPPDATA || path.join(home, 'AppData/Local')],
  }[OS];
  return appData.map((dir) => path.join(dir, E2E_IDENTIFIER));
}

function wipeProfile() {
  for (const dir of profileDirs()) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}

async function cdpIsUp(): Promise<boolean> {
  try {
    return (await fetch(`${CDP_URL}/json/version`)).ok;
  } catch {
    return false;
  }
}

/** True once the app's view shows a route. Asked over plain HTTP, so nothing is attached to the app yet. */
async function viewIsLoaded(): Promise<boolean> {
  try {
    const targets: { type: string; url: string }[] = await (await fetch(`${CDP_URL}/json/list`)).json();
    return targets.some((target) => target.type === 'page' && target.url.startsWith(VIEW_URL) && target.url.includes('#/'));
  } catch {
    return false;
  }
}

async function waitFor(condition: () => Promise<boolean>, timeoutMs: number, what: string) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

function startApp(logPath: string): ChildProcess {
  if (!existsSync(LAUNCHER)) {
    throw new Error(`No e2e build at ${LAUNCHER}. Run "bun run e2e:build" first.`);
  }
  const log = openSync(logPath, 'w');
  const app = spawn(LAUNCHER, [], {
    // Own process group, so the whole tree (launcher, Bun, webview helpers) can be stopped at once.
    detached: OS !== 'win',
    stdio: ['ignore', log, log],
    env: {
      ...process.env,
      LAYERZ_E2E: '1',
      // Windows renders with WebView2, which takes Chromium switches from the environment.
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${E2E_CDP_PORT}`,
    },
  });
  closeSync(log);
  return app;
}

async function stopApp(app: ChildProcess) {
  if (app.pid === undefined) return;
  if (OS === 'win') {
    spawnSync('taskkill', ['/pid', String(app.pid), '/T', '/F']);
  } else {
    try {
      process.kill(-app.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
  await waitFor(async () => !(await cdpIsUp()), 20_000, 'the app to stop');
}

export const test = base.extend<{ app: { cdpUrl: string }; page: Page }>({
  // The running app. A fixture of its own, so the app is stopped even when attaching to it fails.
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from this pattern
  app: async ({}, use, testInfo) => {
    if (await cdpIsUp()) {
      throw new Error(`Port ${E2E_CDP_PORT} is taken: another e2e app instance is still running.`);
    }
    wipeProfile();
    const appLog = testInfo.outputPath('app.log');
    const app = startApp(appLog);
    let loaded = false;
    try {
      // Not just the port: a debugger that attaches before the view has loaded leaves it on about:blank for good.
      await waitFor(viewIsLoaded, 60_000, 'the app to load its view');
      loaded = true;
      await use({ cdpUrl: CDP_URL });
    } finally {
      await stopApp(app);
      wipeProfile();
      if (!loaded || testInfo.status !== testInfo.expectedStatus) {
        await testInfo.attach('app.log', { path: appLog });
      }
    }
  },

  page: async ({ app }, use) => {
    const browser = await chromium.connectOverCDP(app.cdpUrl);
    try {
      const page = browser
        .contexts()[0]
        ?.pages()
        .find((candidate) => candidate.url().startsWith(VIEW_URL));
      if (!page) throw new Error('Attached to the app, but its view is not among the pages.');
      // An app that ignored the parameter must fail here, before a test opens a seed screen.
      if (E2E_HIDE_SECRETS) await expect(page.locator('html.hide-secrets')).toBeAttached();
      await use(page);
    } finally {
      await browser.close();
    }
  },
});

export { expect };
