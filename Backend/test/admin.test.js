const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const USERS = {
  1: { id: 1, username: 'admin', email: 'admin@contoh.id', role: 'admin' },
  2: { id: 2, username: 'budi', email: 'budi@contoh.id', role: 'user' },
  3: { id: 3, username: 'demo_x', email: 'demo_x@demo.invalid', role: 'user' }
};
let writes = [];
let stopped = [];
const db = {
  async execute(sql, params = []) {
    if (sql.startsWith('SELECT id, username')) return [[USERS[params[0]]].filter(Boolean)];
    if (sql.startsWith('INSERT INTO users') && params[0] === 'budi') {
      throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
    }
    writes.push({ sql: sql.trim(), params });
    return [{ affectedRows: 2 }];
  }
};
const stub = (path, exports) => {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
stub('../config/mysql-database', { getDb: () => db });
stub('../utils/job-queue', {
  stopAllJobs: async (userId) => { stopped.push(userId); return { cancelled: 1 }; },
  cancelCrawlJob: async () => {}
});

let server;
let base;
test.before(async () => {
  const app = express();
  app.use(express.json(), (req, res, next) => { req.user = { userId: 1, role: 'admin' }; next(); });
  app.use(require('../routes/admin'));
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
test.beforeEach(() => { writes = []; stopped = []; });

const call = async (method, path, body) => {
  const res = await fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {})
  });
  return { status: res.status, body: await res.json() };
};
const wrote = (start) => writes.find(({ sql }) => sql.startsWith(start));

test('an admin cannot lock out or delete their own account', async () => {
  const attempts = [
    ['PUT', '/users/1/status', { isActive: false }], ['PUT', '/users/1/role', { role: 'user' }],
    ['POST', '/users/1/reset-password'], ['DELETE', '/users/1/sessions'], ['DELETE', '/users/1']
  ];
  for (const [method, path, body] of attempts) assert.equal((await call(method, path, body)).status, 400, path);
  assert.deepEqual(writes, []);
});

test('deactivating a user ends their sessions and crawl jobs', async () => {
  assert.equal((await call('PUT', '/users/2/status', { isActive: false })).status, 200);
  assert.deepEqual(wrote('DELETE FROM user_sessions').params, [2]);
  assert.deepEqual(stopped, [2]);
});

test('role changes reject unknown roles and demo accounts', async () => {
  assert.equal((await call('PUT', '/users/2/role', { role: 'root' })).status, 400);
  assert.equal((await call('PUT', '/users/3/role', { role: 'admin' })).status, 400);
  assert.deepEqual(writes, []);
  assert.equal((await call('PUT', '/users/2/role', { role: 'admin' })).status, 200);
});

test('a reset password is returned once, stored hashed, and never logged', async () => {
  const { body } = await call('POST', '/users/2/reset-password');
  assert.ok(body.password.length >= 12);
  assert.match(wrote('UPDATE users SET password_hash').params[0], /^\$2/);
  assert.ok(!JSON.stringify(writes).includes(body.password));
  assert.equal(wrote('INSERT INTO audit_logs').params[1], 'ADMIN_PASSWORD_RESET');
  assert.deepEqual(wrote('DELETE FROM user_sessions').params, [2]);
});

test('creating a user validates input and reports duplicates', async () => {
  const create = (username, email, role) => call('POST', '/users', { username, email, role });
  assert.equal((await create('ab', 'a@b.id')).status, 400);
  assert.equal((await create('sari', 'bukan-email')).status, 400);
  assert.equal((await create('sari', 'x@demo.invalid')).status, 400);
  assert.equal((await create('budi', 'budi@contoh.id')).status, 409);
  assert.equal((await create('sari', 'sari@contoh.id', 'user')).status, 201);
});

test('an unknown user gives 404', async () => {
  assert.equal((await call('DELETE', '/users/99')).status, 404);
});
