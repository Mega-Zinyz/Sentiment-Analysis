const test = require('node:test');
const assert = require('node:assert/strict');
const { isOriginAllowed } = require('../middleware/cors');

test('exact origins and requests without an origin are allowed', () => {
  assert.equal(isOriginAllowed(undefined, []), true);
  assert.equal(isOriginAllowed('https://contoh.com', ['https://contoh.com']), true);
  assert.equal(isOriginAllowed('https://lain.com', ['https://contoh.com']), false);
});

test('*.domain covers the domain and its subdomains, not lookalikes', () => {
  const patterns = ['*.contoh.com'];
  assert.equal(isOriginAllowed('https://contoh.com', patterns), true);
  assert.equal(isOriginAllowed('https://app.contoh.com', patterns), true);
  assert.equal(isOriginAllowed('https://jahatcontoh.com', patterns), false);
  assert.equal(isOriginAllowed('null', patterns), false);
});

test('protocol wildcards match only that protocol', () => {
  assert.equal(isOriginAllowed('https://apa.saja', ['https://*']), true);
  assert.equal(isOriginAllowed('http://apa.saja', ['https://*']), false);
});
