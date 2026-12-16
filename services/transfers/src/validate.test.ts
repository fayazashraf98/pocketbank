import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateTransferRequest, isSameRequest } from './validate.js';

const KEY = '4e6fad4d-cde6-4b80-8d3d-448bdf33ce80';
const A = 'b8fe7ef1-156b-42c8-875c-dc8d47fa7208';
const B = '17bcb1f2-fd19-406a-a87a-c3b643031790';
const body = (amountMinor: unknown) => ({ fromAccountId: A, toAccountId: B, amountMinor });

function rejected(keyHeader: unknown, b: unknown, message: string) {
  const v = validateTransferRequest(keyHeader, b);
  assert.equal(v.ok, false);
  if (!v.ok) assert.equal(v.error, message);
}

test('accepts a valid request', () => {
  const v = validateTransferRequest(KEY, body(1000));
  assert.equal(v.ok, true);
  if (v.ok) {
    assert.equal(v.value.amount, 1000);
    assert.equal(v.value.key, KEY);
  }
});

test('rejects a missing, malformed or repeated Idempotency-Key header', () => {
  const msg = 'Idempotency-Key header (UUID) is required';
  rejected(undefined, body(100), msg);
  rejected('not-a-uuid', body(100), msg);
  rejected([KEY, KEY], body(100), msg);
});

test('rejects a missing body or bad account ids', () => {
  const msg = 'fromAccountId and toAccountId must be UUIDs';
  rejected(KEY, undefined, msg);
  rejected(KEY, {}, msg);
  rejected(KEY, { fromAccountId: 'abc', toAccountId: B, amountMinor: 100 }, msg);
  rejected(KEY, { fromAccountId: A, toAccountId: 42, amountMinor: 100 }, msg);
});

test('rejects a transfer to the same account', () => {
  rejected(KEY, { fromAccountId: A, toAccountId: A, amountMinor: 100 }, 'cannot transfer to the same account');
});

test('rejects zero, negative, decimal, text and unsafe amounts', () => {
  const msg = 'amountMinor must be a positive integer (cents)';
  rejected(KEY, body(0), msg);
  rejected(KEY, body(-5), msg);
  rejected(KEY, body(1.5), msg);
  rejected(KEY, body('100'), msg);
  rejected(KEY, body(undefined), msg);
  rejected(KEY, body(2 ** 60), msg);
});

test('a repeated key with the same request counts as a repeat', () => {
  const row = { from_account_id: A, to_account_id: B, amount_minor: '1000' };
  assert.equal(isSameRequest(row, { fromAccountId: A, toAccountId: B, amount: 1000 }), true);
});

test('a repeated key with a different request is not a repeat', () => {
  const row = { from_account_id: A, to_account_id: B, amount_minor: '1000' };
  assert.equal(isSameRequest(row, { fromAccountId: A, toAccountId: B, amount: 2000 }), false);
  assert.equal(isSameRequest(row, { fromAccountId: B, toAccountId: A, amount: 1000 }), false);
});
