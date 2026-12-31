/**
 * Skor sentimen satu teks memakai kamus InSet, dengan penanganan negasi.
 *
 * Kata negasi membalik nilai kata sentimen sesudahnya: "tidak bagus" menjadi
 * negatif dan "tidak buruk" menjadi positif. Kata penghubung di antaranya
 * ("tidak terlalu bagus") dilewati. Bila kata sesudahnya tidak ada di kamus,
 * kata negasi dinilai seperti kata biasa.
 *
 * Kata umum tidak dinilai walaupun ada di kamus (InSet memberi "yang" -5 dan
 * "ada" +4), karena tidak membawa sentimen.
 */
const rules = require('../data/negation.json');
const { umum, tambahan } = require('../data/stopwords.json');

const stopwords = new Set([...umum, ...tambahan]);
const fillers = new Set(rules.fillers);
const notNegation = new Set(rules.notNegation);

// Tanda baca ikut disimpan karena negasi tidak menembus batas kalimat.
function tokenise(text) {
  const matches = (text || '').toLowerCase().match(/[a-z]+|[.,!?;:\n]/g) || [];
  return matches.filter((token) => !/^[a-z]$/.test(token));
}

const negatorOf = (token) => (Object.hasOwn(rules.negators, token) ? rules.negators[token] : null);

/** Posisi kata yang dinegasikan oleh kata di `index`, atau -1. */
function findTarget(tokens, index) {
  let next = index + 1;
  while (next - index <= rules.maxFillers && fillers.has(tokens[next])) next++;
  const token = tokens[next];
  return token && /^[a-z]/.test(token) && !fillers.has(token) && !negatorOf(token) ? next : -1;
}

/**
 * @param {string} text
 * @param {Map<string, {sentiment: string, weight: number}>} lexicon
 * @returns {{score: number, matchedTokens: number}}
 */
function scoreTweet(text, lexicon) {
  const tokens = tokenise(text);
  const valueOf = (word) => {
    const entry = lexicon.get(word);
    if (!entry) return null;
    return entry.sentiment === 'negative' ? -entry.weight : entry.weight;
  };

  let score = 0;
  let matchedTokens = 0;
  for (let i = 0; i < tokens.length; i++) {
    const negator = negatorOf(tokens[i]);
    if (negator && notNegation.has(`${negator} ${tokens[i + 1]}`)) {
      i++; // "tidak hanya", "kurang lebih": bukan penyangkalan
      continue;
    }

    const target = negator ? findTarget(tokens, i) : -1;
    const negated = target === -1 || stopwords.has(tokens[target]) ? null : valueOf(tokens[target]);
    let value = null;
    if (negated !== null) value = -negated;
    else if (negator || !stopwords.has(tokens[i])) value = valueOf(negator || tokens[i]);
    if (value === null) continue;

    score += value;
    matchedTokens++;
    if (negated !== null) i = target;
  }
  return { score, matchedTokens };
}

module.exports = { scoreTweet };
