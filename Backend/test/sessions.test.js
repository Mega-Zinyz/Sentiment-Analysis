const test = require('node:test');
const assert = require('node:assert/strict');

let rows = [];
const db = {
  async execute(sql, params) {
    if (sql.startsWith('INSERT')) {
      const [id, userId, token, deviceId, userAgent] = params;
      rows.push({ id, user_id: userId, token, device_id: deviceId, user_agent: userAgent });
    } else if (sql.startsWith('DELETE')) {
      rows = rows.filter((row) => row.device_id !== params[0] || row.id === params[1]);
    } else {
      return [rows.filter((row) => row.user_id === params[0])
        .map(({ id, token, user_agent }) => ({ id, token, user_agent }))];
    }
    return [{ affectedRows: 1 }];
  }
};
const dbPath = require.resolve('../config/mysql-database');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { getDb: () => db } };
const SessionManager = require('../utils/sessionManager');
const { deviceLabel } = require('../utils/deviceLabel');

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const login = (id, deviceId) => SessionManager.startSession(
  { id, username: `u${id}`, role: 'user' }, { ttlHours: 1, deviceId, userAgent: CHROME }
);

test.beforeEach(() => { rows = []; });

test('logging in again on the same browser replaces the old session', async () => {
  const first = await login(1, 'a'.repeat(32));
  const second = await login(1, 'a'.repeat(32));
  assert.notEqual(first, second);
  assert.deepEqual(rows.map((row) => row.token), [second]);
});

test('other browsers and clients without a device id keep their sessions', async () => {
  await login(1, 'a'.repeat(32));
  await login(1, 'b'.repeat(32));
  await login(1, undefined);
  await login(1, undefined);
  assert.equal(rows.length, 4);
});

test('switching accounts on one browser ends the previous account session', async () => {
  await login(1, 'a'.repeat(32));
  await login(2, 'a'.repeat(32));
  assert.deepEqual(rows.map((row) => row.user_id), [2]);
});

test('the list names the device, marks the current one first, and hides tokens', async () => {
  const token = await login(1, 'a'.repeat(32));
  rows.unshift({ id: 'lama', user_id: 1, token: 'x', user_agent: null });
  const sessions = await SessionManager.getUserActiveSessions(1, token);
  assert.deepEqual(sessions.map(({ device, current }) => [device, current]),
    [['Chrome di Windows', true], ['Perangkat tidak dikenal', false]]);
  assert.ok(!JSON.stringify(sessions).includes(token));
});

test('browsers that mention each other are told apart', () => {
  assert.equal(deviceLabel(`${CHROME} Edg/140.0`), 'Edge di Windows');
  assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604.1'), 'Safari di iPhone');
  assert.equal(deviceLabel('Mozilla/5.0 (Linux; Android 15) Chrome/140.0 Mobile Safari/537.36'), 'Chrome di Android');
});
