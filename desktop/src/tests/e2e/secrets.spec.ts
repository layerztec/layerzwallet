import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

import { test, expect } from './fixtures';
import { bitcoinAddresses, normalizeMnemonic, PUBLIC_TEST_MNEMONIC } from './helpers';
import { publishLog, rememberSecret } from './secrets';

// No app: these check what the harness does with a secret and with the log that CI may upload.

// eslint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from this pattern
test('a typed secret is taken out of a log', async ({}, testInfo) => {
  const raw = testInfo.outputPath('raw.log');
  const log = testInfo.outputPath('some.log');
  rememberSecret('zoo zoo zoo wrong');
  writeFileSync(raw, 'started\nsetItem MNEMONIC "zoo zoo zoo wrong"\nagain: zoo zoo zoo wrong\nstopped\n');

  publishLog(raw, log);

  expect(readFileSync(log, 'utf8')).toBe('started\nsetItem MNEMONIC "[secret]"\nagain: [secret]\nstopped\n');
});

// The app trims and lower-cases a seed and puts one space between its words before it stores it.
// eslint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from this pattern
test('a secret is found in the form the app keeps it in', async ({}, testInfo) => {
  const raw = testInfo.outputPath('raw.log');
  const log = testInfo.outputPath('some.log');
  rememberSecret('  Wolf  wolf\twolf Wrong\n');
  writeFileSync(raw, 'stored "wolf wolf wolf wrong"\nas typed "Wolf  wolf\twolf Wrong"\n');

  publishLog(raw, log);

  expect(readFileSync(log, 'utf8')).toBe('stored "[secret]"\nas typed "[secret]"\n');
});

// An empty secret would match between every two letters, a blank one every space.
// eslint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from this pattern
test('an empty or a very short secret does not eat the log', async ({}, testInfo) => {
  const raw = testInfo.outputPath('raw.log');
  const log = testInfo.outputPath('some.log');
  rememberSecret('');
  rememberSecret('   ');
  rememberSecret('a b');
  writeFileSync(raw, 'started a b c\n');

  publishLog(raw, log);

  expect(readFileSync(log, 'utf8')).toBe('started a b c\n');
});

// eslint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from this pattern
test('a log that cannot be cleaned is not published', async ({}, testInfo) => {
  // A folder where the app's log is expected: it cannot be read as a file.
  const raw = testInfo.outputPath('raw.log');
  const log = testInfo.outputPath('some.log');
  mkdirSync(raw);
  writeFileSync(log, 'what an earlier attempt published');

  expect(() => publishLog(raw, log)).toThrow();
  expect(existsSync(log)).toBe(false);
});

// The app trims and lower-cases what it imports. A recipient worked out from the raw text of a secret that ends
// in a newline would be an address of some other wallet.
test('the seed with funds is used in the form the app imports it', () => {
  const asInTheSecret = `  ${PUBLIC_TEST_MNEMONIC.replace('abandon', 'Abandon').replace(/ /g, '  ')}\n`;

  expect(normalizeMnemonic(asInTheSecret)).toBe(PUBLIC_TEST_MNEMONIC);
  expect(bitcoinAddresses(normalizeMnemonic(asInTheSecret), 1)).toEqual(['bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu']);
});
