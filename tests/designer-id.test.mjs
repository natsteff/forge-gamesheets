import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {designerId} from '../app/static/designer-id.mjs';

test('secure-context UUID method is used when available', () => {
  assert.equal(designerId('row', {randomUUID: () => 'test-uuid'}), 'row-test-uuid');
});
test('HTTP path uses random bytes and produces unique version-4 document IDs', () => {
  const source = {getRandomValues: bytes => webcrypto.getRandomValues(bytes)};
  const values = new Set();
  for (let i=0; i<100; i++) {
    const value = designerId('row', source);
    assert.match(value, /^row-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    values.add(value);
  }
  assert.equal(values.size, 100);
});
