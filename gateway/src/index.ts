import Fastify from 'fastify';
import cors from '@fastify/cors';
import proxy from '@fastify/http-proxy';
import { randomUUID } from 'node:crypto';

const ACCOUNTS_URL = process.env.ACCOUNTS_URL ?? 'http://localhost:3001';
const LEDGER_URL = process.env.LEDGER_URL ?? 'http://localhost:3002';
const TRANSFERS_URL = process.env.TRANSFERS_URL ?? 'http://localhost:3003';
const TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS ?? 3000);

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

function replyOptions() {
  return {
    rewriteRequestHeaders: (req: { id: string }, headers: Record<string, unknown>) => ({
      ...headers,
      'x-correlation-id': req.id,
    }),
    rewriteHeaders: (headers: Record<string, unknown>) => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(headers)) {
        const key = k.toLowerCase();
        if (key.startsWith('access-control-') || key === 'x-correlation-id') continue;
        out[k] = v;
      }
      return out;
    },
    onError: (reply: any, { error }: { error: any }) => {
      reply.log.error(error);
      reply.code(error?.statusCode === 504 ? 504 : 502).send({
        error: 'upstream service unavailable, please retry',
      });
    },
  };
}

function route(prefix: string, upstream: string, rewritePrefix: string) {
  app.register(proxy, {
    upstream,
    prefix,
    rewritePrefix,
    http: { requestOptions: { timeout: TIMEOUT_MS } },
    replyOptions: replyOptions(),
  } as any);
}

app.get('/health', async () => ({ status: 'ok' }));

app.addHook('onRequest', async (req, reply) => {
  if (req.url.startsWith('/api/ledger') && req.method !== 'GET' && req.method !== 'OPTIONS') {
    return reply.code(405).send({ error: 'ledger is read-only from outside' });
  }
});

route('/api/accounts', ACCOUNTS_URL, '/accounts');
route('/api/transfers', TRANSFERS_URL, '/transfers');
route('/api/ledger', LEDGER_URL, '/');

await app.listen({ port: 8080, host: '0.0.0.0' });
