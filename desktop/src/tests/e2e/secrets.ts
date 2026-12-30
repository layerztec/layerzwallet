import { readFileSync, rmSync, writeFileSync } from 'node:fs';

// What the tests of this run have typed as a secret.
const typed = new Set<string>();

export function rememberSecret(secret: string) {
  typed.add(secret);
}

/**
 * Takes every secret typed so far out of a file that will be published: the app's log, which CI uploads for a failed test.
 * The app is not known to log a seed. This is for the day a dependency starts to log what goes over the bridge.
 * A file that cannot be cleaned is removed.
 */
export function redactFile(file: string) {
  try {
    const text = readFileSync(file, 'utf8');
    let clean = text;
    for (const secret of typed) clean = clean.split(secret).join('[secret]');
    if (clean !== text) writeFileSync(file, clean);
  } catch (error) {
    rmSync(file, { force: true, recursive: true });
    throw error;
  }
}
