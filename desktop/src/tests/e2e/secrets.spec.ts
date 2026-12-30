import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

import { test, expect } from './fixtures';
import { redactFile, rememberSecret } from './secrets';

// No app: these check what the harness does with a log before CI may upload it.

// eslint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from this pattern
test('a typed secret is taken out of a log', async ({}, testInfo) => {
  const log = testInfo.outputPath('some.log');
  rememberSecret('zoo zoo zoo wrong');
  writeFileSync(log, 'started\nsetItem MNEMONIC "zoo zoo zoo wrong"\nagain: zoo zoo zoo wrong\nstopped\n');

  redactFile(log);

  expect(readFileSync(log, 'utf8')).toBe('started\nsetItem MNEMONIC "[secret]"\nagain: [secret]\nstopped\n');
});

// The app trims and lower-cases a seed and puts one space between its words before it stores it.
// eslint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from this pattern
test('a secret is found in the form the app keeps it in', async ({}, testInfo) => {
  const log = testInfo.outputPath('some.log');
  rememberSecret('  Wolf  wolf\twolf Wrong\n');
  writeFileSync(log, 'stored "wolf wolf wolf wrong"\nas typed "Wolf  wolf\twolf Wrong"\n');

  redactFile(log);

  expect(readFileSync(log, 'utf8')).toBe('stored "[secret]"\nas typed "[secret]"\n');
});

// An empty secret would match between every two letters, a blank one every space.
// eslint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from this pattern
test('an empty or a very short secret does not eat the log', async ({}, testInfo) => {
  const log = testInfo.outputPath('some.log');
  rememberSecret('');
  rememberSecret('   ');
  rememberSecret('a b');
  writeFileSync(log, 'started a b c\n');

  redactFile(log);

  expect(readFileSync(log, 'utf8')).toBe('started a b c\n');
});

// eslint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from this pattern
test('a log that cannot be cleaned is removed', async ({}, testInfo) => {
  // A folder where a file is expected: it cannot be read as one.
  const log = testInfo.outputPath('folder.log');
  mkdirSync(log);

  expect(() => redactFile(log)).toThrow();
  expect(existsSync(log)).toBe(false);
});
