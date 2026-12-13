import Fastify from 'fastify';
import cors from '@fastify/cors';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const pool = new pg.Pool({
  connectionString:
    process.env.DATABASE_URL ?? 'postgres://postgres:dev@localhost:5434/ledger',
});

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

app.get('/health', async () => ({ status: 'ok' }));

type Entry = { accountId: string; amountMinor: number; kind: string };

// Post one transaction: several entries that must sum to zero
app.post('/transactions', async (req, reply) => {
  const { transactionId, entries } = (req.body ?? {}) as {
    transactionId?: string;
    entries?: Entry[];
  };

  if (!transactionId || !UUID.test(transactionId)) {
    return reply.code(400).send({ error: 'transactionId must be a UUID' });
  }
  if (!Array.isArray(entries) || entries.length < 2 || entries.length > 10) {
    return reply.code(400).send({ error: 'entries must contain 2 to 10 items' });
  }
  for (const e of entries) {
    if (!e || !UUID.test(e.accountId)) {
      return reply.code(400).send({ error: 'each entry needs a UUID accountId' });
    }
    if (!Number.isSafeInteger(e.amountMinor) || e.amountMinor === 0) {
      return reply.code(400).send({ error: 'amountMinor must be a non-zero integer (cents)' });
    }
    if (typeof e.kind !== 'string' || e.kind.length === 0) {
      return reply.code(400).send({ error: 'each entry needs a kind' });
    }
  }
  const sum = entries.reduce((s, e) => s + e.amountMinor, 0);
  if (sum !== 0) {
    return reply.code(400).send({ error: 'entries must sum to zero' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const e of entries) {
      await client.query(
        'INSERT INTO ledger_entries (transaction_id, account_id, amount_minor, kind) VALUES ($1, $2, $3, $4)',
        [transactionId, e.accountId, e.amountMinor, e.kind],
      );
    }
    await client.query('COMMIT');
    return reply.code(201).send({ transactionId, status: 'posted' });
  } catch (err) {
    await client.query('ROLLBACK');
    // unique violation = this transaction was already posted (a duplicate request)
    if ((err as { code?: string }).code === '23505') {
      return reply.code(200).send({ transactionId, status: 'already_posted' });
    }
    throw err;
  } finally {
    client.release();
  }
});

// Balance is always computed from entries, never stored
app.get('/accounts/:id/balance', async (req, reply) => {
  const { id } = req.params as { id: string };
  if (!UUID.test(id)) return reply.code(400).send({ error: 'id must be a UUID' });
  const { rows } = await pool.query(
    'SELECT COALESCE(SUM(amount_minor), 0)::text AS balance FROM ledger_entries WHERE account_id = $1',
    [id],
  );
  return { accountId: id, balanceMinor: Number(rows[0].balance) };
});

app.get('/accounts/:id/entries', async (req, reply) => {
  const { id } = req.params as { id: string };
  if (!UUID.test(id)) return reply.code(400).send({ error: 'id must be a UUID' });
  const { rows } = await pool.query(
    'SELECT id, transaction_id, amount_minor, kind, created_at FROM ledger_entries WHERE account_id = $1 ORDER BY id DESC LIMIT 100',
    [id],
  );
  return rows;
});

// The key invariant: the sum of ALL entries must be zero
app.get('/ledger/invariant', async () => {
  const { rows } = await pool.query(
    'SELECT COALESCE(SUM(amount_minor), 0)::text AS total FROM ledger_entries',
  );
  return { totalMinor: Number(rows[0].total), ok: Number(rows[0].total) === 0 };
});

await app.listen({ port: 3002, host: '0.0.0.0' });
