import assert from 'assert';
import { test } from 'vitest';
import { getDecimalsByNetwork } from '../../models/network-getters';
import { capitalizeFirstLetter, formatBalance, formatExactAmount, formatFiatBalance } from '../../modules/string-utils';
import { NETWORK_BITCOIN, NETWORK_ROOTSTOCK } from '../../types/networks';

test('capitalizeFirstLetter', () => {
  assert.strictEqual(capitalizeFirstLetter('hello world'), 'Hello world');
  assert.strictEqual(capitalizeFirstLetter('Hello world'), 'Hello world');
  assert.strictEqual(capitalizeFirstLetter('111'), '111');
  assert.strictEqual(capitalizeFirstLetter(''), '');
});

test('formatBalance', () => {
  assert.strictEqual(formatBalance('123000000', getDecimalsByNetwork(NETWORK_BITCOIN), 8), '1.23');
  assert.strictEqual(formatBalance('123456789', getDecimalsByNetwork(NETWORK_BITCOIN), 8), '1.23456789');
  assert.strictEqual(formatBalance('123456789', getDecimalsByNetwork(NETWORK_BITCOIN), 2), '1.23');
  assert.strictEqual(formatBalance('123456789', getDecimalsByNetwork(NETWORK_BITCOIN), 4), '1.2346'); // rounding up
  assert.strictEqual(formatBalance('1', getDecimalsByNetwork(NETWORK_BITCOIN)), '0.00000001'); // 1 sat should be displayed properly for btc

  assert.strictEqual(formatBalance('6000000', 0, 0), '6000000'); // no decimals means displayed as is
});

test('formatFiatBalance', () => {
  assert.strictEqual(formatFiatBalance('1011138556590607', getDecimalsByNetwork(NETWORK_ROOTSTOCK), 105338.6), '106.51');
});

// An RGB asset can have up to 18 decimals. The confirm screen showed 8 and
// said "0" for one base unit of a nine-decimal asset, while that unit was sent.
test('formatExactAmount keeps every digit of the amount', () => {
  assert.strictEqual(formatExactAmount(1n, 9), '0.000000001');
  assert.strictEqual(formatExactAmount('1', 18), '0.000000000000000001');
  assert.strictEqual(formatExactAmount(123456789012345678901n, 18), '123.456789012345678901');
  assert.strictEqual(formatExactAmount('1500000', 6), '1.5');
  assert.strictEqual(formatExactAmount(100000000n, 6), '100');
  assert.strictEqual(formatExactAmount('0', 9), '0');
  assert.strictEqual(formatExactAmount(42n, 0), '42');
});
