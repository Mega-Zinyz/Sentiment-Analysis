/** Pembersihan teks dan penyimpanan ke raw_twitter_data, dipakai semua jalur impor. */
const INSERT_CHUNK_SIZE = 500;

const stripUrls = (text) => (text || '')
  .replace(/https?:\/\/[^\s]+/g, '')
  .replace(/\s+/g, ' ')
  .trim();

const normalizeTweet = (text) => stripUrls(
  (text || '')
    .toLowerCase()
    .replace(/https?:\/\/[^\s]+/g, '')
    .replace(/@\w+/g, '')
    .replace(/#(\w+)/g, '$1')
    .replace(/\brt\b/g, '')
);

/**
 * @param {Array[]} rows [user_id, session_id, raw_data, timestamp, username, clean_text]
 * @returns {Promise<number>} jumlah baris tersimpan
 */
async function insertRawTweets(db, rows) {
  let inserted = 0;
  for (let i = 0; i < rows.length; i += INSERT_CHUNK_SIZE) {
    const chunk = rows.slice(i, i + INSERT_CHUNK_SIZE);
    const [result] = await db.execute(
      `INSERT INTO raw_twitter_data
       (user_id, session_id, raw_data, timestamp_extracted, username_extracted, clean_text)
       VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')}`,
      chunk.flat()
    );
    inserted += result.affectedRows;
  }
  return inserted;
}

module.exports = { stripUrls, normalizeTweet, insertRawTweets };
