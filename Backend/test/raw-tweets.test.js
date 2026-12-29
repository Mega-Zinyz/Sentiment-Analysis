const test = require('node:test');
const assert = require('node:assert');
const { stripUrls, normalizeTweet, insertRawTweets } = require('../utils/rawTweets');

test('stripUrls removes links but keeps case, mentions and hashtags', () => {
  assert.equal(stripUrls('Halo @budi  #Medan https://t.co/abc'), 'Halo @budi #Medan');
  assert.equal(stripUrls(null), '');
});

test('normalizeTweet lowercases and drops links, mentions, RT and the hash sign', () => {
  assert.equal(normalizeTweet('RT @budi: Bagus #Medan https://t.co/abc'), ': bagus medan');
});

test('insertRawTweets saves every row across chunks', async () => {
  const sizes = [];
  const db = { execute: async (sql, params) => { sizes.push(params.length / 6); return [{ affectedRows: params.length / 6 }]; } };
  const rows = Array.from({ length: 1201 }, () => [1, 's', 'a', null, 'u', 'a']);
  assert.equal(await insertRawTweets(db, rows), 1201);
  assert.deepEqual(sizes, [500, 500, 201]);
});
