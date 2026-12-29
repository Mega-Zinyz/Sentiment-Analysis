const test = require('node:test');
const assert = require('node:assert');
const { isDemoEmail, isBlockedForDemo } = require('../utils/demoAccount');

const demo = { email: 'demo_ab12@demo.invalid' };
const regular = { email: 'orang@example.com' };

test('isDemoEmail only matches the reserved demo domain', () => {
  assert.equal(isDemoEmail('demo_ab12@demo.invalid'), true);
  assert.equal(isDemoEmail(' X@DEMO.INVALID '), true);
  assert.equal(isDemoEmail('demo_ab12@example.com'), false);
  assert.equal(isDemoEmail(undefined), false);
});

test('demo accounts cannot change credentials or start crawls', () => {
  assert.equal(isBlockedForDemo(demo, 'PUT', '/api/profile/password'), true);
  assert.equal(isBlockedForDemo(demo, 'POST', '/api/crawler/start?x=1'), true);
  assert.equal(isBlockedForDemo(demo, 'POST', '/API/Crawler/start'), true);
  assert.equal(isBlockedForDemo(demo, 'GET', '/api/profile'), false);
  assert.equal(isBlockedForDemo(demo, 'POST', '/api/raw-data/upload'), false);
  assert.equal(isBlockedForDemo(regular, 'PUT', '/api/profile/password'), false);
});
