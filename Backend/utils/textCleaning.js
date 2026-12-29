/**
 * Pembersihan dataset sebelum dilabeli: membuang duplikat dan jejak identitas.
 * Case folding, stopword, dan stemming tidak di sini, tetapi di skrip Python saat model dilatih.
 */

const IDENTITY_PATTERNS = [
  /https?:\/\/\s*\S*|\bpic\.twitter\S*|\bwa\.me\S*/gi,           // tautan
  /[^\s@]+@[^\s@]+\.\w+/g,                                       // email
  /^RT\s+@?\w+:\s*/i,                                            // "RT akun:"
  /@\s?\w+/g,                                                    // mention
  /\S+\.\w{2,}\/\S*|\S*\/status\/\S*|\S*\?(?:igshid|spref|utm_\w+)=\S*/gi, // tautan tanpa http
  /\S*\/\S*-\S*-\S*|\S*-\S*-\S*-\S*\/\S*|\S+\/(?=\s?…)/g,         // sisa tautan yang terpotong
  /\S*\w(?:-\w+){4,}\S*/g,                                       // judul berita dari tautan, a-b-c-d-e
  /(?<!\d)(?:\+?62|0)8[\d\s-]{7,12}\d(?!\d)/g                    // nomor telepon
];

function removeIdentity(text) {
  return IDENTITY_PATTERNS
    .reduce((result, pattern) => result.replace(pattern, ' '), text || '')
    .replace(/(^|\s)…(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Teks dianggap sama bila hanya berbeda huruf besar, tanda baca, emoji, atau spasi. */
const duplicateKey = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Hitung perubahan tanpa menyimpannya, supaya bisa ditampilkan dulu ke pengguna.
 * @param {{id: number, clean_text: string}[]} rows
 * @returns {{updates: {id, before, text}[], duplicates: {id, text}[], empty: number[], remaining: number}}
 */
function planCleaning(rows, { removeDuplicates = true, anonymize = true } = {}) {
  const seen = new Set();
  const updates = [];
  const duplicates = [];
  const empty = [];

  for (const { id, clean_text: before } of rows) {
    const text = anonymize ? removeIdentity(before) : (before || '');
    const key = duplicateKey(text);
    if (!key) {
      empty.push(id); // hanya berisi tautan, mention, atau simbol
    } else if (removeDuplicates && seen.has(key)) {
      duplicates.push({ id, text });
    } else {
      seen.add(key);
      if (text !== before) updates.push({ id, before, text });
    }
  }
  return { updates, duplicates, empty, remaining: rows.length - duplicates.length - empty.length };
}

const COARSE_WORD = /^(?:(?:ke)?(?:goblo?[kg]+|tolol)\w*|anj(?:ing|ir|ay)\w{0,3}|bangsat\w*|konto?l\w*|asu|bego|idiot|tai|babi|memek|jancok|ngentot\w*|bajingan|bokep|sangean|pekok|kadrun|drun|cebong|kampret)$/i;

/**
 * Sensor untuk tampilan saja. Jangan dipakai sebelum analisis: kata kasar adalah
 * penanda sentimen negatif yang kuat, jadi menyensornya mengubah hasil model.
 */
const maskCoarseWords = (text) => (text || '').replace(/\p{L}+/gu, (word) => (
  COARSE_WORD.test(word) ? word[0] + '*'.repeat(word.length - 2) + word.at(-1) : word
));

module.exports = { removeIdentity, planCleaning, maskCoarseWords };
