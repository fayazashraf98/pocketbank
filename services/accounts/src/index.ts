import Fastify from 'fastify';
import cors from '@fastify/cors';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const pool = new pg.Pool({
  connectionString:
    process.env.DATABASE_URL ?? 'postgres://postgres:dev@localhost:5433/accounts',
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

app.post('/accounts', async (req, reply) => {
  const { ownerName } = (req.body ?? {}) as { ownerName?: string };
  if (!ownerName || ownerName.length > 100) {
    return reply.code(400).send({ error: 'ownerName is required (max 100 chars)' });
  }
  const { rows } = await pool.query(
    'INSERT INTO accounts (owner_name) VALUES ($1) RETURNING id, owner_name, created_at',
    [ownerName],
  );
  return reply.code(201).send(rows[0]);
});

app.get('/accounts/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuid.test(id)) {
    return reply.code(400).send({ error: 'id must be a UUID' });
  }
  const { rows } = await pool.query(
    'SELECT id, owner_name, created_at FROM accounts WHERE id = $1',
    [id],
  );
  if (rows.length === 0) {
    return reply.code(404).send({ error: 'account not found' });
  }
  return rows[0];
});

await app.listen({ port: 3001, host: '0.0.0.0' });
