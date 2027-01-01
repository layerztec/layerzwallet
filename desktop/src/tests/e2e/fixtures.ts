import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { test as base, chromium, expect, type Browser, type Page } from '@playwright/test';

import { E2E_CDP_PORT, E2E_HIDE_SECRETS, E2E_IDENTIFIER } from './e2e-config';
import { publishLog } from './secrets';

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

/** Every place the app keeps state: wallet storage (userData), the webview profile and its caches. */
function profileDirs(): string[] {
  const home = homedir();
  const appData: (string | undefined)[] = {
    macos: [path.join(home, 'Library/Application Support'), path.join(home, 'Library/Caches')],
    // The webview profile is under ~/.cache whatever XDG_CACHE_HOME says: Electrobun's native side does not read it.
    linux: [process.env.XDG_DATA_HOME || path.join(home, '.local/share'), path.join(home, '.cache'), process.env.XDG_CACHE_HOME],
    win: [process.env.LOCALAPPDATA || path.join(home, 'AppData/Local')],
  }[OS];
  return appData.filter((dir): dir is string => !!dir).map((dir) => path.join(dir, E2E_IDENTIFIER));
}

function wipeProfile() {
  for (const dir of profileDirs()) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}

// A port that takes the connection and never answers must not hold a wait past its deadline.
const CDP_REPLY_MS = 5_000;

/** Whether anything holds the debugging port. Something that does not answer in time holds it too. */
async function cdpIsUp(): Promise<boolean> {
  try {
    await fetch(`${CDP_URL}/json/version`, { signal: AbortSignal.timeout(CDP_REPLY_MS) });
    return true;
  } catch (error) {
    return (error as Error).name === 'TimeoutError';
  }
}

/** True once the app's view shows a route. Asked over plain HTTP, so nothing is attached to the app yet. */
async function viewIsLoaded(): Promise<boolean> {
  try {
    const reply = await fetch(`${CDP_URL}/json/list`, { signal: AbortSignal.timeout(CDP_REPLY_MS) });
    const targets: { type: string; url: string }[] = await reply.json();
    return targets.some((target) => target.type === 'page' && target.url.startsWith(VIEW_URL) && target.url.includes('#/'));
  } catch {
    return false;
  }
}

/** Polls until the condition holds. False when it did not within the time given. */
async function settles(condition: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return true;
}

async function waitFor(condition: () => Promise<boolean>, timeoutMs: number, what: string) {
  if (!(await settles(condition, timeoutMs))) throw new Error(`Timed out waiting for ${what}`);
}

/**
 * A plain dev build (`bun run start`, `bun run dev`) lands in the same folder, with the identifier of the
 * real app. Starting that one would run the tests in a developer's own profile.
 */
function assertE2EBuild() {
  if (!existsSync(LAUNCHER)) {
    throw new Error(`No e2e build at ${LAUNCHER}. Run "bun run e2e:build" first.`);
  }
  // Where the app itself reads its identifier from, on every OS.
  const versionFile = path.join(path.dirname(LAUNCHER), '../Resources/version.json');
  const { identifier } = JSON.parse(readFileSync(versionFile, 'utf8'));
  if (identifier !== E2E_IDENTIFIER) {
    throw new Error(`The build at ${BUILD_DIR} is "${identifier}", not an e2e build. Run "bun run e2e:build" first.`);
  }
}

// What the app writes. Not the name CI uploads (app.log): that one is a copy made when the test ends,
// with the secrets taken out.
const RAW_LOG = 'app.raw.log';

/** `again`: a second start in the same test, which keeps the profile and adds to the same log. */
function startApp(logPath: string, again = false): ChildProcess {
  assertE2EBuild();
  const log = openSync(logPath, again ? 'a' : 'w');
  const app = spawn(LAUNCHER, [], {
    // Own process group, so the whole tree (launcher, Bun, webview helpers) can be stopped at once.
    detached: OS !== 'win',
    stdio: ['ignore', log, log],
    env: {
      ...process.env,
      LAYERZ_E2E: '1',
      // Windows renders with WebView2, which takes Chromium switches from the environment.
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${E2E_CDP_PORT}`,
      // Not inherited: it would move the webview profile to a folder the tests do not wipe.
      WEBVIEW2_USER_DATA_FOLDER: undefined,
      // Not inherited: the app has no use for the seed with funds, a test types it in.
      TEST_MNEMONIC: undefined,
    },
  });
  closeSync(log);
  return app;
}

/** Throws if the launcher could not be run at all. Node says why in an event that comes later. */
async function assertStarted(app: ChildProcess) {
  if (app.pid !== undefined) return;
  const error = await new Promise<Error>((resolve) => app.once('error', resolve));
  throw new Error(`The app did not start: ${error.message}`);
}

/** Whether any process the app started is still there. On Windows only the launcher can be asked. */
function appIsRunning(app: ChildProcess): boolean {
  if (OS === 'win') return app.exitCode === null && app.signalCode === null;
  try {
    process.kill(-app.pid!, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function signalApp(app: ChildProcess, signal: NodeJS.Signals) {
  try {
    process.kill(-app.pid!, signal);
  } catch {
    // already gone
  }
}

/** Returns only once the processes are gone and the port is free: the next test wipes the profile and starts the app again. */
async function stopApp(app: ChildProcess) {
  if (app.pid === undefined) return;
  // Asked each time before a signal: once the app is gone, its ids may belong to another program.
  if (OS === 'win') {
    if (appIsRunning(app)) spawnSync('taskkill', ['/pid', String(app.pid), '/T', '/F'], { timeout: 15_000 });
  } else {
    if (appIsRunning(app)) signalApp(app, 'SIGTERM');
    // The app quits by itself within a few seconds. One that hangs is killed.
    if (!(await settles(async () => !appIsRunning(app), 10_000))) signalApp(app, 'SIGKILL');
  }
  await waitFor(async () => !appIsRunning(app) && !(await cdpIsUp()), 20_000, 'the app to stop');
}

/** Waits for the app's view and attaches to it. The caller closes the browser, which only detaches. */
async function attach(app: RunningApp): Promise<{ browser: Browser; page: Page }> {
  // Not just the port: a debugger that attaches before the view has loaded leaves it on about:blank for good.
  await waitFor(async () => !appIsRunning(app.process) || (await viewIsLoaded()), 60_000, 'the app to load its view');
  if (!appIsRunning(app.process)) throw new Error('The app exited before it loaded its view: see app.log.');
  const browser = await chromium.connectOverCDP(CDP_URL);
  try {
    const page = browser
      .contexts()[0]
      ?.pages()
      .find((candidate) => candidate.url().startsWith(VIEW_URL));
    if (!page) throw new Error('Attached to the app, but its view is not among the pages.');
    // An app that ignored the parameter must fail here, before a test opens a seed screen.
    if (E2E_HIDE_SECRETS) await expect(page.locator('html.hide-secrets')).toBeAttached();
    return { browser, page };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

type RunningApp = { process: ChildProcess };

type Fixtures = {
  app: RunningApp;
  page: Page;
  /** Stops the app and starts it again on the same profile, as a user who quits and comes back. Gives the new page. */
  relaunch: () => Promise<Page>;
};

export const test = base.extend<Fixtures>({
  // The app, started but not yet up. It is handed on at once: Playwright stops only what a fixture has handed on,
  // so an interrupt or a timeout while the app comes up would otherwise leave it running.
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from this pattern
  app: async ({}, use, testInfo) => {
    if (await cdpIsUp()) {
      throw new Error(`Port ${E2E_CDP_PORT} is taken: another e2e app instance is still running.`);
    }
    wipeProfile();
    const rawLog = testInfo.outputPath(RAW_LOG);
    const appLog = testInfo.outputPath('app.log');
    const app: RunningApp = { process: startApp(rawLog) };
    try {
      await assertStarted(app.process);
      await use(app);
    } finally {
      try {
        // Again if a relaunch put a new process in while the old one was being stopped.
        let stopped: ChildProcess;
        do {
          stopped = app.process;
          await stopApp(stopped);
        } while (app.process !== stopped);
      } finally {
        try {
          // The log first: a wipe that fails must not cost the one file that says why.
          // Whether or not the test failed: CI uploads app.log from the disk.
          publishLog(rawLog, appLog);
          rmSync(rawLog, { force: true });
          if (testInfo.status !== testInfo.expectedStatus) {
            await testInfo.attach('app.log', { path: appLog });
          }
        } finally {
          // Whatever happened before: the profile may hold a seed.
          wipeProfile();
        }
      }
    }
  },

  page: async ({ app }, use) => {
    const { browser, page } = await attach(app);
    try {
      await use(page);
    } finally {
      await browser.close();
    }
  },

  relaunch: async ({ app }, use, testInfo) => {
    const browsers: Browser[] = [];
    let over = false;
    try {
      await use(async () => {
        await stopApp(app.process);
        // A test that ran out of time is not stopped: it goes on while its fixtures are torn down.
        // An app started now would be started after the app fixture had stopped the old one, and nobody would stop it.
        if (over) throw new Error('The test ended while the app was being restarted.');
        // The app fixture stops whatever is in here, so the new process goes in before anything can wait or fail.
        app.process = startApp(testInfo.outputPath(RAW_LOG), true);
        await assertStarted(app.process);
        const { browser, page } = await attach(app);
        if (over) {
          // the teardown below has already closed what it knew of
          await browser.close();
          throw new Error('The test ended while the app was being restarted.');
        }
        browsers.push(browser);
        return page;
      });
    } finally {
      // First: this runs before the app fixture stops the app.
      over = true;
      for (const browser of browsers) await browser.close();
    }
  },
});

export { expect };
