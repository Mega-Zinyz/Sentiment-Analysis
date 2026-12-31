/** Statistik kata untuk halaman insight: frekuensi, awan kata, kata kunci per sentimen, dan n-gram. */
const SENTIMENTS = ['positive', 'negative', 'neutral'];
const NGRAM_ROW_LIMIT = 1000;

const STOP_WORDS = new Set([
  // Potongan URL dan media sosial
  `http https www com net org co id io bit ly dlvr it goo gl ow tco amp rt via pic twitter instagram
   youtube tiktok`,
  // Kata tugas bahasa Inggris
  `the a an and or but in on at to for of with by is are was were be been being have has had do does
   did will would could should may might must can this that these those i you he she we they me him
   her us them my your his its our their not no so if as`,
  // Kata tugas bahasa Indonesia
  `yang dan di ke dari ini itu untuk dengan pada adalah atau juga tidak sudah karena jadi oleh
   sebagai ada akan bisa telah lebih dalam pun nih lah kah tah deh dong sih yah ya iya oke wah hmm
   hah nah apa siapa bagaimana mengapa dimana kapan berapa dapat harus boleh mau ingin perlu buat
   guna terhadap kepada tentang seperti hingga sebab dg dgn yg sy gw gue lo lu aku kamu saya kami
   kita mereka dia nya mu ku jika kalau maka agar supaya namun tetapi melainkan bahwa saat ketika
   setelah sebelum paling sangat sekali agak terlalu cukup sebuah suatu satu dua tiga dst`
].join(' ').split(/\s+/));

/** Kata bermakna dari sebuah tweet, tanpa URL, mention, dan kata tugas. */
function extractWords(text) {
  const cleaned = (text || '').toLowerCase().replace(/https?:\/\/\S+|www\.\S+/g, ' ').replace(/@\w+/g, ' ');
  return (cleaned.match(/\b[a-z]{3,}\b/g) || []).filter((word) => !STOP_WORDS.has(word));
}

function countAll(tokenLists) {
  const counts = new Map();
  for (const tokens of tokenLists) {
    for (const token of tokens) counts.set(token, (counts.get(token) || 0) + 1);
  }
  return counts;
}

const mostCommon = (counts, limit) => [...counts].sort(([, a], [, b]) => b - a).slice(0, limit);

const ngrams = (words, n) =>
  words.slice(0, Math.max(0, words.length - n + 1)).map((_, i) => words.slice(i, i + n).join(' '));

function analyzeWords(rows) {
  const wordsPerRow = rows.map((row) => extractWords(row.clean_text));
  const counts = countAll(wordsPerRow);

  const cloud = mostCommon(counts, 100);
  const maxCount = cloud[0]?.[1] || 1;

  const keywordsFor = (sentiment) => mostCommon(
    countAll(wordsPerRow.filter((_, i) => rows[i].predicted_sentiment?.toLowerCase() === sentiment)), 20
  ).map(([word, count]) => ({ word, count }));

  const ngramRows = wordsPerRow.slice(0, NGRAM_ROW_LIMIT);
  const commonNgrams = (n) => mostCommon(countAll(ngramRows.map((words) => ngrams(words, n))), 20)
    .map(([ngram, count]) => ({ ngram, count }));

  return {
    word_counts: mostCommon(counts, 50).map(([word, count]) => ({ word, count })),
    word_cloud_data: cloud.map(([text, count]) => ({ text, size: Math.max(12, (count / maxCount) * 48) })),
    sentiment_keywords: Object.fromEntries(SENTIMENTS.map((sentiment) => [sentiment, keywordsFor(sentiment)])),
    ngram_analysis: { bigrams: commonNgrams(2), trigrams: commonNgrams(3) }
  };
}

module.exports = { extractWords, analyzeWords };
