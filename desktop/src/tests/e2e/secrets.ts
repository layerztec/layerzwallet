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
 * Writes a copy of the app's log with every remembered secret taken out. The copy is what gets published: CI
 * uploads it for a failed test. The app itself writes to the raw file, which is never uploaded, so nothing the
 * app writes late, and nothing left behind by a worker that died, can get around this.
 * A seed is matched as its words in a row, in any letter case and with any white space between them: the app
 * trims and lower-cases a seed before it stores it. Not matched: a seed printed one word at a time or encoded,
 * and what is derived from it.
 * The app is not known to log a seed. This is for the day a dependency starts to log what goes over the bridge.
 * If the copy cannot be made, there is none.
 */
export function publishLog(rawFile: string, publishedFile: string) {
  try {
    let text = readFileSync(rawFile, 'utf8');
    for (const words of typed.values()) {
      const pattern = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
      text = text.replace(new RegExp(pattern, 'gi'), '[secret]');
    }
    writeFileSync(publishedFile, text);
  } catch (error) {
    rmSync(publishedFile, { force: true, recursive: true });
    throw error;
  }
}
