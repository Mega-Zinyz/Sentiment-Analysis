const test = require('node:test');
const assert = require('node:assert/strict');
const { removeIdentity, planCleaning, maskCoarseWords } = require('../utils/textCleaning');

test('removeIdentity drops links, accounts, and contacts but keeps the sentence', () => {
  assert.equal(removeIdentity('RT @budi: Bagus! #Medan https://t.co/abc cc @ani'), 'Bagus! #Medan cc');
  assert.equal(removeIdentity('Hubungi 0812-3456-7890 atau a.b@mail.com ya'), 'Hubungi atau ya');
  assert.equal(removeIdentity('Baca ini /budi/status/18068898912 …'), 'Baca ini');
  assert.equal(removeIdentity('Berita baru x.co/123/generasi-emas-tahun-2045/ …'), 'Berita baru');
  assert.equal(removeIdentity('Emas 2045 ajak-generasi-muda-wujudkan-visi'), 'Emas 2045');
});

test('removeIdentity leaves ordinary slashes, dates, and numbers alone', () => {
  const text = 'S1/S2 anak-anak naik 15% per 28/12/2026, target 2045 dan/atau 2050';
  assert.equal(removeIdentity(text), text);
});

test('planCleaning keeps the first of each duplicate and drops empty rows', () => {
  const rows = ['Indonesia Emas 2045', 'INDONESIA EMAS, 2045!!', '@budi https://t.co/a', 'Lain @ani']
    .map((clean_text, i) => ({ id: i + 1, clean_text }));
  const plan = planCleaning(rows);
  assert.deepEqual(plan.duplicates.map((d) => d.id), [2]);
  assert.deepEqual(plan.empty, [3]);
  assert.deepEqual(plan.updates, [{ id: 4, before: 'Lain @ani', text: 'Lain' }]);
  assert.equal(plan.remaining, 2);
});

test('planCleaning does only what was asked', () => {
  const rows = [{ id: 1, clean_text: 'Halo @budi' }, { id: 2, clean_text: 'halo @budi' }];
  assert.deepEqual(planCleaning(rows, { removeDuplicates: false, anonymize: false }), { updates: [], duplicates: [], empty: [], remaining: 2 });
});

test('maskCoarseWords censors whole words only', () => {
  assert.equal(maskCoarseWords('Tolol, dasar goblokkk'), 'T***l, dasar g******k');
  assert.equal(maskCoarseWords('pantai Ranjay Sanjaya tetapi asumsi'), 'pantai Ranjay Sanjaya tetapi asumsi');
});
