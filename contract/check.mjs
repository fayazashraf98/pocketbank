import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import YAML from 'yaml';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GW = process.env.GATEWAY_URL ?? 'http://localhost:8080';
const SPECS = [
  'services/accounts/openapi.yaml',
  'services/transfers/openapi.yaml',
  'services/ledger/openapi.yaml',
];

function deref(node, doc) {
  if (Array.isArray(node)) return node.map((n) => deref(n, doc));
  if (node && typeof node === 'object') {
    if (typeof node.$ref === 'string') {
      const target = node.$ref.replace(/^#\//, '').split('/').reduce((o, k) => o?.[k], doc);
      if (!target) throw new Error('unresolved reference ' + node.$ref);
      return deref(target, doc);
    }
    return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, deref(v, doc)]));
  }
  return node;
}

// Objects that list their properties must not return anything else.
function strict(schema) {
  if (Array.isArray(schema)) return schema.map(strict);
  if (schema && typeof schema === 'object') {
    const out = Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, strict(v)]));
    if (out.type === 'object' && out.properties && out.additionalProperties === undefined) {
      out.additionalProperties = false;
    }
    return out;
  }
  return schema;
}

const ops = new Map();
for (const file of SPECS) {
  const doc = YAML.parse(fs.readFileSync(path.join(root, file), 'utf8'));
  const resolved = deref(doc, doc);
  const base = new URL(resolved.servers[0].url).pathname.replace(/\/$/, '');
  for (const [p, item] of Object.entries(resolved.paths)) {
    for (const [method, op] of Object.entries(item)) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
      ops.set(op.operationId, { file, base, p, method: method.toUpperCase(), op });
    }
  }
}

const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);

async function call(opId, { params = {}, body, headers = {} } = {}) {
  const o = ops.get(opId);
  if (!o) throw new Error(`operationId ${opId} is not in any OpenAPI file`);
  const urlPath = o.p.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(params[k]));
  const res = await fetch(GW + o.base + urlPath, {
    method: o.method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
  return { o, status: res.status, json, text };
}

let pass = 0;
let fail = 0;
const covered = new Set();

function verify(name, r, expect) {
  covered.add(r.o.op.operationId);
  const problems = [];
  if (r.status !== expect) {
    problems.push(`expected status ${expect}, got ${r.status}: ${r.text.slice(0, 200)}`);
  }
  const responses = r.o.op.responses ?? {};
  const spec = responses[String(r.status)] ?? responses.default;
  if (!spec) {
    problems.push(`status ${r.status} is not documented in ${r.o.file}`);
  } else {
    const schema = spec.content?.['application/json']?.schema;
    if (schema) {
      if (r.json === undefined) {
        problems.push('response body is not JSON');
      } else {
        const validate = ajv.compile(strict(schema));
        if (!validate(r.json)) {
          problems.push('body does not match the contract: ' + ajv.errorsText(validate.errors));
        }
      }
    }
  }
  if (problems.length === 0) {
    pass++;
    console.log(`PASS  ${name}`);
  } else {
    fail++;
    console.log(`FAIL  ${name}`);
    for (const p of problems) console.log(`        ${p}`);
  }
}

const ALICE = 'b8fe7ef1-156b-42c8-875c-dc8d47fa7208';
const BOB = '17bcb1f2-fd19-406a-a87a-c3b643031790';
const NOBODY = '00000000-0000-0000-0000-000000000000';

console.log('== Accounts ==');
let r = await call('createAccount', { body: { ownerName: 'Contract Test' } });
verify('createAccount 201', r, 201);
const fresh = r.json?.id;
verify('createAccount 400', await call('createAccount', { body: {} }), 400);
verify('getAccount 200', await call('getAccount', { params: { id: ALICE } }), 200);
verify('getAccount 404', await call('getAccount', { params: { id: NOBODY } }), 404);
verify('getAccount 400', await call('getAccount', { params: { id: 'abc' } }), 400);

console.log('== Transfers ==');
const key = randomUUID();
const tb = { fromAccountId: ALICE, toAccountId: BOB, amountMinor: 1 };
verify('createTransfer 201', await call('createTransfer', { body: tb, headers: { 'Idempotency-Key': key } }), 201);
verify('createTransfer 200 (repeat)', await call('createTransfer', { body: tb, headers: { 'Idempotency-Key': key } }), 200);
verify('createTransfer 409', await call('createTransfer', { body: { ...tb, amountMinor: 2 }, headers: { 'Idempotency-Key': key } }), 409);
verify('createTransfer 400', await call('createTransfer', { body: { ...tb, amountMinor: 0 }, headers: { 'Idempotency-Key': randomUUID() } }), 400);
verify('createTransfer 422', await call('createTransfer', { body: { fromAccountId: fresh ?? NOBODY, toAccountId: BOB, amountMinor: 100 }, headers: { 'Idempotency-Key': randomUUID() } }), 422);
verify('getTransfer 200', await call('getTransfer', { params: { id: key } }), 200);
verify('getTransfer 404', await call('getTransfer', { params: { id: randomUUID() } }), 404);

console.log('== Ledger ==');
verify('getBalance 200', await call('getBalance', { params: { id: ALICE } }), 200);
verify('getBalance 400', await call('getBalance', { params: { id: 'abc' } }), 400);
verify('listEntries 200', await call('listEntries', { params: { id: ALICE } }), 200);
verify('listEntries 400', await call('listEntries', { params: { id: 'abc' } }), 400);
verify('checkInvariant 200', await call('checkInvariant'), 200);

console.log('== Coverage ==');
for (const [id, o] of ops) {
  if (o.op['x-internal']) continue;
  if (covered.has(id)) {
    pass++;
    console.log(`PASS  ${id} has a contract scenario`);
  } else {
    fail++;
    console.log(`FAIL  ${id} is in the OpenAPI file but has no contract scenario`);
  }
}

console.log(`\nPassed: ${pass}   Failed: ${fail}`);
process.exit(fail === 0 ? 0 : 1);
