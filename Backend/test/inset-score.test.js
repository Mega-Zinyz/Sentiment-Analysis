const test = require('node:test');
const assert = require('node:assert');
const { scoreTweet } = require('../utils/insetScore');

const lexicon = new Map([
  ['bagus', { sentiment: 'positive', weight: 2 }],
  ['buruk', { sentiment: 'negative', weight: 4 }],
  ['ada', { sentiment: 'positive', weight: 4 }],
  ['terlalu', { sentiment: 'negative', weight: 3 }],
  ['tidak', { sentiment: 'negative', weight: 5 }],
  ['hanya', { sentiment: 'negative', weight: 3 }]
]);
const score = (text) => scoreTweet(text, lexicon).score;

test('negasi membalik kata sentimen sesudahnya', () => {
  assert.equal(score('bagus'), 2);
  assert.equal(score('tidak bagus'), -2);
  assert.equal(score('tidak buruk'), 4);
  assert.equal(score('Gak bagus'), -2);
});

test('kata penghubung di antara negasi dan kata sentimen dilewati', () => {
  assert.equal(score('tidak terlalu bagus'), -2);
  assert.equal(score('tidak ada buruk'), 4);
});

test('negasi hanya mengenai satu kata dan berhenti di tanda baca', () => {
  assert.equal(score('tidak bagus bagus'), 0);
  assert.equal(score('tidak. bagus'), -3);
});

test('kata negasi tanpa sasaran dinilai seperti kata biasa', () => {
  assert.equal(score('tidak tahu'), -5);
  assert.equal(score('tidak'), -5);
  assert.equal(score('tidak ada'), -5);
});

test('"tidak hanya" bukan penyangkalan', () => {
  assert.equal(score('tidak hanya bagus'), 2);
});

test('kata umum tidak dinilai walaupun ada di kamus', () => {
  assert.equal(score('ada'), 0);
  assert.equal(score('ada yang bagus'), 2);
});

test('teks kosong bernilai nol', () => {
  assert.deepEqual(scoreTweet(null, lexicon), { score: 0, matchedTokens: 0 });
});
