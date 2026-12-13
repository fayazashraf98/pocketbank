import Fastify from 'fastify';
import cors from '@fastify/cors';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { completeTransfer, startRelay } from './outbox.js';

const pool = new pg.Pool({
  connectionString:
    process.env.DATABASE_URL ?? 'postgres://postgres:dev@localhost:5435/transfers',
});
const ACCOUNTS_URL = process.env.ACCOUNTS_URL ?? 'http://localhost:3001';
const LEDGER_URL = process.env.LEDGER_URL ?? 'http://localhost:3002';
const TIMEOUT_MS = Number(process.env.CALL_TIMEOUT_MS ?? 2000);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const app = Fastify({
  logger: true,
  requestIdHeader: 'x-correlation-id',
  genReqId: () => randomUUID(),
});

await app.register(cors, {
  origin: process.env.ALLOWED_ORIGIN ?? 'http://localhost:5173',
  exposedHeaders: ['x-correlation-id'],
});

app.addHook('onSend', async (req, reply) => {
  reply.header('x-correlation-id', req.id);
});

// every outgoing call has a timeout and forwards the correlation id
function call(url: string, correlationId: string, init: RequestInit = {}) {
  return fetch(url, {
    ...init,
    headers: {
      'content-type': 'application/json',
      'x-correlation-id': correlationId,
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

type Row = {
  id: string;
  from_account_id: string;
  to_account_id: string;
  amount_minor: string;
  status: string;
  reason: string | null;
};

const view = (r: Row) => ({
  id: r.id,
  fromAccountId: r.from_account_id,
  toAccountId: r.to_account_id,
  amountMinor: Number(r.amount_minor),
  status: r.status,
  reason: r.reason,
});

async function setStatus(id: string, status: string, reason: string | null = null) {
  await pool.query(
    'UPDATE transfers SET status = $2, reason = $3, updated_at = now() WHERE id = $1',
    [id, status, reason],
  );
}

app.get('/health', async () => ({ status: 'ok' }));

app.get('/transfers/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  if (!UUID.test(id)) return reply.code(400).send({ error: 'id must be a UUID' });
  const { rows } = await pool.query('SELECT * FROM transfers WHERE id = $1', [id]);
  if (rows.length === 0) return reply.code(404).send({ error: 'transfer not found' });
  return view(rows[0]);
});

app.post('/transfers', async (req, reply) => {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || !UUID.test(key)) {
    return reply.code(400).send({ error: 'Idempotency-Key header (UUID) is required' });
  }
  const { fromAccountId, toAccountId, amountMinor } = (req.body ?? {}) as {
    fromAccountId?: string;
    toAccountId?: string;
    amountMinor?: number;
  };
  if (!fromAccountId || !UUID.test(fromAccountId) || !toAccountId || !UUID.test(toAccountId)) {
    return reply.code(400).send({ error: 'fromAccountId and toAccountId must be UUIDs' });
  }
  if (fromAccountId === toAccountId) {
    return reply.code(400).send({ error: 'cannot transfer to the same account' });
  }
  if (!Number.isSafeInteger(amountMinor) || (amountMinor as number) <= 0) {
    return reply.code(400).send({ error: 'amountMinor must be a positive integer (cents)' });
  }
  const amount = amountMinor as number;

  // reserve the idempotency key; if it already exists, we get no row back
  const inserted = await pool.query(
    `INSERT INTO transfers (id, from_account_id, to_account_id, amount_minor, status)
     VALUES ($1, $2, $3, $4, 'pending')
     ON CONFLICT (id) DO NOTHING
     RETURNING *`,
    [key, fromAccountId, toAccountId, amount],
  );

  if (inserted.rowCount === 0) {
    const { rows } = await pool.query('SELECT * FROM transfers WHERE id = $1', [key]);
    const existing = rows[0] as Row;
    const same =
      existing.from_account_id === fromAccountId &&
      existing.to_account_id === toAccountId &&
      Number(existing.amount_minor) === amount;
    if (!same) {
      return reply.code(409).send({ error: 'Idempotency-Key was already used with a different request' });
    }
    if (existing.status !== 'pending') {
      return reply.code(200).send(view(existing));
    }
    // still pending: fall through and try again (safe, the ledger ignores duplicates)
  }

  const cid = req.id;
  try {
    for (const accountId of [fromAccountId, toAccountId]) {
      const r = await call(`${ACCOUNTS_URL}/accounts/${accountId}`, cid);
      if (r.status === 404) {
        await setStatus(key, 'rejected', `account ${accountId} not found`);
        return reply.code(422).send({ error: `account ${accountId} not found`, status: 'rejected' });
      }
      if (!r.ok) throw new Error(`accounts service returned ${r.status}`);
    }

    const b = await call(`${LEDGER_URL}/accounts/${fromAccountId}/balance`, cid);
    if (!b.ok) throw new Error(`ledger balance returned ${b.status}`);
    const { balanceMinor } = (await b.json()) as { balanceMinor: number };
    if (balanceMinor < amount) {
      await setStatus(key, 'rejected', 'insufficient funds');
      return reply.code(422).send({ error: 'insufficient funds', status: 'rejected' });
    }

    const p = await call(`${LEDGER_URL}/transactions`, cid, {
      method: 'POST',
      body: JSON.stringify({
        transactionId: key,
        entries: [
          { accountId: fromAccountId, amountMinor: -amount, kind: 'debit' },
          { accountId: toAccountId, amountMinor: amount, kind: 'credit' },
        ],
      }),
    });
    if (!p.ok) throw new Error(`ledger post returned ${p.status}`);

    await completeTransfer(pool, key, fromAccountId, toAccountId, amount);
    return reply.code(201).send({
      id: key, fromAccountId, toAccountId, amountMinor: amount, status: 'completed', reason: null,
    });
  } catch (err) {
    req.log.error(err);
    const timedOut = (err as Error).name === 'TimeoutError';
    return reply.code(timedOut ? 504 : 502).send({
      error: 'a dependency failed; the transfer is pending, retry with the same Idempotency-Key',
      status: 'pending',
    });
  }
});

startRelay(pool, app.log, process.env.FRAUD_URL ?? 'http://localhost:3004', TIMEOUT_MS);

await app.listen({ port: 3003, host: '0.0.0.0' });
