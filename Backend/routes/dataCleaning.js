const { getDb } = require('../config/mysql-database');
const { planCleaning } = require('../utils/textCleaning');

const MIN_ITEMS = 20; // sama dengan batas minimal saat upload
const CHUNK_SIZE = 500;

const chunks = (list) => Array.from(
  { length: Math.ceil(list.length / CHUNK_SIZE) },
  (_, i) => list.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE)
);

async function saveCleaning(db, userId, sessionId, { updates, duplicates, empty, remaining }) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    for (const ids of chunks([...duplicates.map((row) => row.id), ...empty])) {
      await conn.query(
        'DELETE FROM raw_twitter_data WHERE user_id = ? AND session_id = ? AND id IN (?)', [userId, sessionId, ids]
      );
    }
    for (const chunk of chunks(updates)) {
      await conn.query(
        `UPDATE raw_twitter_data SET clean_text = CASE id ${'WHEN ? THEN ? '.repeat(chunk.length)}END
         WHERE user_id = ? AND session_id = ? AND id IN (?)`,
        [...chunk.flatMap(({ id, text }) => [id, text]), userId, sessionId, chunk.map((row) => row.id)]
      );
    }
    await conn.execute(
      'UPDATE data_sessions SET total_items = ?, valid_items = ? WHERE user_id = ? AND session_id = ?',
      [remaining, remaining, userId, sessionId]
    );
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

/**
 * Bersihkan dataset yang belum dilabeli.
 * POST /api/raw-data/clean/:sessionId  { removeDuplicates, anonymize, apply }
 * Tanpa `apply: true` hanya mengembalikan pratinjau.
 */
async function cleanSessionHandler(req, res) {
  try {
    const { userId } = req.user;
    const { sessionId } = req.params;
    const { removeDuplicates = true, anonymize = true, apply = false } = req.body || {};
    const db = getDb();

    const [[session]] = await db.execute(
      'SELECT status FROM data_sessions WHERE user_id = ? AND session_id = ?', [userId, sessionId]
    );
    if (!session) return res.status(404).json({ error: 'Sesi tidak ditemukan' });

    const [rows] = await db.execute(
      `SELECT id, clean_text, (sentiment_label IS NOT NULL OR predicted_sentiment IS NOT NULL) AS used
       FROM raw_twitter_data WHERE user_id = ? AND session_id = ? ORDER BY id`,
      [userId, sessionId]
    );
    const locked = ['uploading', 'processing'].includes(session.status) || rows.some((row) => row.used);

    const plan = planCleaning(rows, { removeDuplicates: removeDuplicates === true, anonymize: anonymize === true });
    const summary = {
      total: rows.length,
      remaining: plan.remaining,
      duplicates: plan.duplicates.length,
      empty: plan.empty.length,
      changed: plan.updates.length,
      locked
    };

    if (apply !== true) {
      return res.json({
        ...summary,
        examples: plan.updates.slice(0, 3).map(({ before, text }) => ({ before, after: text }))
      });
    }
    if (locked) {
      return res.status(409).json({ error: 'Data yang sedang diproses atau sudah dilabeli tidak bisa dibersihkan. Upload ulang sebagai sesi baru.' });
    }
    if (plan.remaining < MIN_ITEMS) {
      return res.status(400).json({ error: `Hanya tersisa ${plan.remaining} data setelah dibersihkan, minimal ${MIN_ITEMS}.` });
    }

    await saveCleaning(db, userId, sessionId, plan);
    res.json({ ...summary, applied: true });
  } catch (error) {
    console.error('Gagal membersihkan data:', error);
    res.status(500).json({ error: 'Gagal membersihkan data' });
  }
}

module.exports = { cleanSessionHandler };
