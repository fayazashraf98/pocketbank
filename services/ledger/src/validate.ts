export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Entry = { accountId: string; amountMinor: number; kind: string };
export type TxInput = { transactionId: string; entries: Entry[] };
export type Validation = { ok: true; value: TxInput } | { ok: false; error: string };

export function validateTransaction(body: unknown): Validation {
  const { transactionId, entries } = (body ?? {}) as {
    transactionId?: string;
    entries?: Entry[];
  };

  if (!transactionId || !UUID.test(transactionId)) {
    return { ok: false, error: 'transactionId must be a UUID' };
  }
  if (!Array.isArray(entries) || entries.length < 2 || entries.length > 10) {
    return { ok: false, error: 'entries must contain 2 to 10 items' };
  }
  for (const e of entries) {
    if (!e || typeof e.accountId !== 'string' || !UUID.test(e.accountId)) {
      return { ok: false, error: 'each entry needs a UUID accountId' };
    }
    if (!Number.isSafeInteger(e.amountMinor) || e.amountMinor === 0) {
      return { ok: false, error: 'amountMinor must be a non-zero integer (cents)' };
    }
    if (typeof e.kind !== 'string' || e.kind.length === 0) {
      return { ok: false, error: 'each entry needs a kind' };
    }
  }
  const sum = entries.reduce((s, e) => s + e.amountMinor, 0);
  if (sum !== 0) {
    return { ok: false, error: 'entries must sum to zero' };
  }
  return { ok: true, value: { transactionId, entries } };
}
