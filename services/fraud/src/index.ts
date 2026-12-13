import Fastify from 'fastify';
import cors from '@fastify/cors';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const pool = new pg.Pool({
  connectionString:
    process.env.DATABASE_URL ?? 'postgres://postgres:dev@localhost:5436/fraud',
});
const LARGE_MINOR = Number(process.env.FRAUD_LARGE_MINOR ?? 100000);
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

// Receive an event. Safe to send the same event many times.
app.post('/events', async (req, reply) => {
  const { eventId, type, data } = (req.body ?? {}) as {
    eventId?: string;
    type?: string;
    data?: {
      transferId?: string;
      fromAccountId?: string;
      toAccountId?: string;
      amountMinor?: number;
    };
  };
  if (!eventId || !UUID.test(eventId)) {
    return reply.code(400).send({ error: 'eventId must be a UUID' });
  }
  if (type !== 'transfer.completed') {
    return reply.code(400).send({ error: 'unsupported event type' });
  }
  if (
    !data ||
    !data.transferId || !UUID.test(data.transferId) ||
    !data.fromAccountId || !UUID.test(data.fromAccountId) ||
    !Number.isSafeInteger(data.amountMinor)
  ) {
    return reply.code(400).send({ error: 'data needs transferId, fromAccountId, amountMinor' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const inserted = await client.query(
      'INSERT INTO inbox (event_id, type, payload) VALUES ($1, $2, $3) ON CONFLICT (event_id) DO NOTHING',
      [eventId, type, JSON.stringify(data)],
    );
    if (inserted.rowCount === 0) {
      await client.query('ROLLBACK');
      return reply.code(200).send({ status: 'duplicate_ignored' });
    }
    if ((data.amountMinor as number) >= LARGE_MINOR) {
      await client.query(
        'INSERT INTO fraud_flags (event_id, transfer_id, account_id, amount_minor, reason) VALUES ($1, $2, $3, $4, $5)',
        [eventId, data.transferId, data.fromAccountId, data.amountMinor, 'large transfer'],
      );
    }
    await client.query('COMMIT');
    return reply.code(202).send({ status: 'accepted' });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

app.get('/flags', async () => {
  const { rows } = await pool.query(
    'SELECT id::text, event_id, transfer_id, account_id, amount_minor::text, reason, created_at FROM fraud_flags ORDER BY id DESC LIMIT 100',
  );
  return rows;
});

await app.listen({ port: 3004, host: '0.0.0.0' });
