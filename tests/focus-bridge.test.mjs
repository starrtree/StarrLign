import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { timingSafeEqual } from 'node:crypto';

function load(path, bindings, names) {
  const source = readFileSync(new URL('../' + path, import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '')
    .replace(/^export /gm, '');
  const js = stripTypeScriptTypes(source);
  return new Function(...Object.keys(bindings), js + '\nreturn {' + names.join(',') + '}')(...Object.values(bindings));
}
const rev = load('src/lib/focus-revision.ts', { timingSafeEqual }, ['bridgeConfigured','focusAuthorized','isRevision','readRevision','advanceRevision']);
const env = (token) => {
  process.env.APP_BASIC_AUTH_USERNAME = 'fixture';
  process.env.APP_BASIC_AUTH_PASSWORD = 'fixture';
  if (token) process.env.STARRLIGN_FOCUS_TOKEN = token;
  else delete process.env.STARRLIGN_FOCUS_TOKEN;
};
const token = 'fictional-token-unused-outside-of-this-test';
function request(method, payload, authorization = 'Bearer ' + token, path = '') {
  const url = 'https://example.invalid/api/focus' + path;
  return Object.assign(new Request(url, { method, headers: { 'content-type': 'application/json', authorization }, ...(payload ? { body: JSON.stringify(payload) } : {}) }), { nextUrl: new URL(url) });
}
function fixtures() {
  const calls = [];
  let revision = 4;
  let status = 'todo';
  const db = {
    async execute(input) {
      const sql = typeof input === 'string' ? input : input.sql;
      calls.push(sql);
      if (sql.startsWith('SELECT value')) return { rows: [{ value: String(revision) }] };
      if (sql.startsWith('SELECT id, name')) return { rows: [{ id: 'p', name: 'Example' }] };
      if (sql.startsWith('SELECT id, title')) return { rows: [{ id: 't', title: 'Do thing', status }] };
      if (sql.startsWith('SELECT id, status')) return { rows: input.args[0] === 't' ? [{ id: 't', status }] : [] };
      if (sql.startsWith('UPDATE tasks')) { status = input.args[0]; return { rows: [] }; }
      if (sql.startsWith('INSERT OR REPLACE INTO app_state')) { revision = Number(input.args[0]); return { rows: [] }; }
      throw new Error('Unexpected query');
    },
    async transaction(mode) {
      calls.push('BEGIN ' + mode);
      return { execute: this.execute.bind(this), async commit() { calls.push('COMMIT'); }, close() { calls.push('CLOSE'); } };
    },
  };
  const routes = load('src/app/api/focus/route.ts', { ...rev, NextResponse: { json: Response.json.bind(Response) }, initializeDatabase: async () => {}, turso: db }, ['GET','PATCH']);
  return { routes, calls };
}

test('disabled or unauthorized requests do not query the database', async () => {
  const { routes, calls } = fixtures();
  env();
  assert.equal((await routes.GET(request('GET'))).status, 404);
  env(token);
  assert.equal((await routes.GET(request('GET', null, 'Bearer ' + 'x'.repeat(token.length)))).status, 401);
  assert.deepEqual(calls, []);
});

test('project view returns the revision and does not query sensitive fields', async () => {
  env(token);
  const { routes, calls } = fixtures();
  const response = await routes.GET(request('GET', null, 'Bearer ' + token, '?projectId=p'));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.deepEqual(await response.json(), { project: {id:'p',name:'Example'}, tasks:[{id:'t',title:'Do thing',status:'todo'}], revision:4 });
  assert.ok(calls.every(sql => !/SELECT \*|documents|budgets|moneyEntries|notes/i.test(sql)));
});

test('one-task write, validation and stale-write refusal', async () => {
  env(token);
  const { routes, calls } = fixtures();
  const invalid = await routes.PATCH(request('PATCH', { taskId:'t', status:'done', revision:4, notes:'unexpected' }));
  assert.equal(invalid.status, 400);
  const ok = await routes.PATCH(request('PATCH', { taskId:'t', status:'done', revision:4 }));
  assert.equal(ok.status, 200);
  const payload = await ok.json();
  assert.equal(payload.task.status, 'done');
  assert.equal(payload.revision, 5);
  assert.ok(payload.task.completedAt);
  const stale = await routes.PATCH(request('PATCH', { taskId:'t', status:'todo', revision:4 }));
  assert.equal(stale.status, 409);
  const missing = await routes.PATCH(request('PATCH', { taskId:'missing', status:'todo', revision:5 }));
  assert.equal(missing.status, 404);
  assert.equal(calls.filter(s => s.startsWith('UPDATE tasks')).length, 1);
  assert.equal(calls.filter(s => s === 'COMMIT').length, 1);
});
