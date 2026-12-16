import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateTransaction } from './validate.js';

const TX = '11111111-1111-4111-8111-111111111111';
const A = 'b8fe7ef1-156b-42c8-875c-dc8d47fa7208';
const B = '17bcb1f2-fd19-406a-a87a-c3b643031790';

const entries = (a: number, b: number) => [
  { accountId: A, amountMinor: a, kind: 'debit' },
  { accountId: B, amountMinor: b, kind: 'credit' },
];

function rejected(body: unknown, message: string) {
  const v = validateTransaction(body);
  assert.equal(v.ok, false);
  if (!v.ok) assert.equal(v.error, message);
}

test('accepts a balanced two-entry transaction', () => {
  const v = validateTransaction({ transactionId: TX, entries: entries(-2500, 2500) });
  assert.equal(v.ok, true);
});

test('accepts a balanced three-entry transaction (transfer plus fee)', () => {
  const v = validateTransaction({
    transactionId: TX,
    entries: [
      { accountId: A, amountMinor: -1100, kind: 'debit' },
      { accountId: B, amountMinor: 1000, kind: 'credit' },
      { accountId: '00000000-0000-0000-0000-000000000002', amountMinor: 100, kind: 'fee' },
    ],
  });
  assert.equal(v.ok, true);
});

test('rejects a missing or empty body', () => {
  rejected(undefined, 'transactionId must be a UUID');
  rejected(null, 'transactionId must be a UUID');
  rejected({}, 'transactionId must be a UUID');
});

test('rejects a transactionId that is not a UUID', () => {
  rejected({ transactionId: 'abc', entries: entries(-1, 1) }, 'transactionId must be a UUID');
});

test('rejects entries that do not sum to zero', () => {
  rejected({ transactionId: TX, entries: entries(-100, 50) }, 'entries must sum to zero');
});

test('rejects fewer than 2 or more than 10 entries', () => {
  rejected({ transactionId: TX, entries: [] }, 'entries must contain 2 to 10 items');
  rejected(
    { transactionId: TX, entries: [{ accountId: A, amountMinor: 1, kind: 'x' }] },
    'entries must contain 2 to 10 items',
  );
  const eleven = Array.from({ length: 11 }, (_, i) => ({
    accountId: A,
    amountMinor: i % 2 === 0 ? 1 : -1,
    kind: 'x',
  }));
  rejected({ transactionId: TX, entries: eleven }, 'entries must contain 2 to 10 items');
});

test('rejects zero, decimal and non-numeric amounts', () => {
  const msg = 'amountMinor must be a non-zero integer (cents)';
  rejected({ transactionId: TX, entries: entries(0, 0) }, msg);
  rejected({ transactionId: TX, entries: entries(-1.5, 1.5) }, msg);
  rejected({ transactionId: TX, entries: entries('-5' as unknown as number, 5) }, msg);
});

test('rejects an entry with a bad account id or no kind', () => {
  rejected(
    { transactionId: TX, entries: [{ accountId: 'nope', amountMinor: -1, kind: 'x' }, { accountId: B, amountMinor: 1, kind: 'x' }] },
    'each entry needs a UUID accountId',
  );
  rejected(
    { transactionId: TX, entries: [{ accountId: A, amountMinor: -1, kind: '' }, { accountId: B, amountMinor: 1, kind: 'x' }] },
    'each entry needs a kind',
  );
});
