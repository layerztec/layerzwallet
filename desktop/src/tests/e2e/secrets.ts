import { readFileSync, rmSync, writeFileSync } from 'node:fs';

// What the tests of this worker have typed as a secret, each as its words. Playwright starts a new worker after
// a failed test, so the seed with funds is put in at once and not only by the test that types it.
const typed = new Map<string, string[]>();

/** Shorter than this is not a secret worth the risk of a log with half of its text replaced. */
const MIN_LENGTH = 8;

export function rememberSecret(secret: string) {
  const words = secret.trim().split(/\s+/);
  const key = words.join(' ').toLowerCase();
  if (key.length >= MIN_LENGTH) typed.set(key, words);
}

if (process.env.TEST_MNEMONIC) rememberSecret(process.env.TEST_MNEMONIC);

/**
 * Takes every remembered secret out of a file that will be published: the app's log, which CI uploads for a failed test.
 * A seed is matched as its words in a row, in any letter case and with any white space between them: the app
 * trims and lower-cases a seed before it stores it. Not matched: a seed printed one word at a time or encoded,
 * and what is derived from it.
 * The app is not known to log a seed. This is for the day a dependency starts to log what goes over the bridge.
 * A file that cannot be cleaned is removed.
 */
export function redactFile(file: string) {
  try {
    const text = readFileSync(file, 'utf8');
    let clean = text;
    for (const words of typed.values()) {
      const pattern = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
      clean = clean.replace(new RegExp(pattern, 'gi'), '[secret]');
    }
    if (clean !== text) writeFileSync(file, clean);
  } catch (error) {
    rmSync(file, { force: true, recursive: true });
    throw error;
  }
}
