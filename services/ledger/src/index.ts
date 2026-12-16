import Fastify from 'fastify';
import cors from '@fastify/cors';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { UUID, validateTransaction } from './validate.js';

const pool = new pg.Pool({
  connectionString:
    process.env.DATABASE_URL ?? 'postgres://postgres:dev@localhost:5434/ledger',
});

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

app.post('/transactions', async (req, reply) => {
  const v = validateTransaction(req.body);
  if (!v.ok) return reply.code(400).send({ error: v.error });
  const { transactionId, entries } = v.value;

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
    if ((err as { code?: string }).code === '23505') {
      return reply.code(200).send({ transactionId, status: 'already_posted' });
    }
    throw err;
  } finally {
    client.release();
  }
});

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

app.get('/ledger/invariant', async () => {
  const { rows } = await pool.query(
    'SELECT COALESCE(SUM(amount_minor), 0)::text AS total FROM ledger_entries',
  );
  return { totalMinor: Number(rows[0].total), ok: Number(rows[0].total) === 0 };
});

await app.listen({ port: 3002, host: '0.0.0.0' });
