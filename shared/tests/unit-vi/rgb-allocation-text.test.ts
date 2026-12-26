import assert from 'assert';
import { describe, it } from 'vitest';

import { rgbAllocationText } from '../../modules/rgb-allocation-text';

describe('rgbAllocationText: the line under an output that holds an asset', () => {
  it('writes an amount the mobile engine hands over as a bigint', () => {
    assert.strictEqual(rgbAllocationText({ assignment: { type: 'Fungible', amount: 250n }, settled: true }), '{"type":"Fungible","amount":"250"} · settled');
  });

  it('keeps every digit of an amount above 2^53', () => {
    assert.strictEqual(rgbAllocationText({ assignment: { type: 'Fungible', amount: 9007199254740993n }, settled: false }), '{"type":"Fungible","amount":"9007199254740993"} · pending');
  });

  it('writes an amount the web engine hands over as a number the same way as before', () => {
    assert.strictEqual(rgbAllocationText({ assignment: { type: 'Fungible', amount: 250 }, settled: true }), '{"type":"Fungible","amount":250} · settled');
  });

  it('does not fail on an output whose assignment is missing', () => {
    assert.strictEqual(rgbAllocationText({ settled: false }), '(no assignment) · pending');
  });
});
