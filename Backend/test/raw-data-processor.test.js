const test = require('node:test');
const assert = require('node:assert');
const { parseRawTwitterData } = require('../utils/rawDataProcessor');

test('a plain sentence with commas is kept whole, not parsed as CSV', () => {
  const text = 'Layanan cepat, petugas ramah, dan ruangannya bersih';
  const parsed = parseRawTwitterData(text);
  assert.equal(parsed.success, true);
  assert.equal(parsed.timestamp, null);
  assert.equal(parsed.message, text);
});

test('a CSV row that starts with a date is still split into columns', () => {
  const parsed = parseRawTwitterData('2022-03-31T14:32:04Z,budi,Pelayanannya bagus,1');
  assert.equal(parsed.timestamp, '2022-03-31T14:32:04Z');
  assert.equal(parsed.username, 'budi');
});
