/** Sesi data mentah: daftar, isi, progres unggahan, dan ubah/hapus baris. */
const { getDb } = require('../config/mysql-database');
const { routeHandler } = require('../utils/routeHandler');

const MIN_LABELED = 15;

/** GET /api/raw-data/sessions */
const getSessionsHandler = routeHandler('Failed to get sessions', async (req, res) => {
  const [rows] = await getDb().execute(
    `SELECT ds.session_id, ds.session_name, ds.total_items, ds.status, ds.analysis_type,
            ds.created_at, ds.updated_at, ds.completed_at,
            COUNT(CASE WHEN rtd.is_training_sample = 1 THEN 1 END) AS labeled_items,
            COUNT(rtd.predicted_sentiment) AS predicted_items
     FROM data_sessions ds
     LEFT JOIN raw_twitter_data rtd ON rtd.session_id = ds.session_id AND rtd.user_id = ds.user_id
     WHERE ds.user_id = ?
     GROUP BY ds.id
     ORDER BY ds.created_at DESC`,
    [req.user.userId]
  );
  res.json({
    success: true,
    sessions: rows.map((session) => ({
      ...session,
      labeling_progress: `${session.labeled_items}/${MIN_LABELED}`,
      can_analyze: session.labeled_items >= MIN_LABELED && session.status !== 'processing'
    }))
  });
});

/** GET /api/raw-data/session/:sessionId — seluruh isi sesi beserta ringkasannya. */
const getSessionDataHandler = routeHandler('Failed to get session data', async (req, res) => {
  const { sessionId } = req.params;
  const [data] = await getDb().execute(
    `SELECT id, raw_data, timestamp_extracted, username_extracted, clean_text, sentiment_label,
            is_training_sample, predicted_sentiment, prediction_confidence, created_at
     FROM raw_twitter_data
     WHERE user_id = ? AND session_id = ?
     ORDER BY created_at`,
    [req.user.userId, sessionId]
  );
  if (!data.length) return res.status(404).json({ error: 'Session not found' });

  const count = (matches) => data.filter(matches).length;
  res.json({
    success: true,
    sessionId,
    data,
    stats: {
      total: data.length,
      labeled: count((item) => item.sentiment_label),
      predicted: count((item) => item.predicted_sentiment),
      unlabeled: count((item) => !item.sentiment_label && !item.is_training_sample)
    }
  });
});

/** GET /api/raw-data/view/:sessionId?limit=50&offset=0 */
const viewSessionDataHandler = routeHandler('Failed to fetch session data', async (req, res) => {
  const db = getDb();
  const { sessionId } = req.params;
  const limit = Math.max(1, parseInt(req.query.limit, 10) || 50);
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);

  const [[session]] = await db.execute(
    'SELECT session_id FROM data_sessions WHERE session_id = ? AND user_id = ?', [sessionId, req.user.userId]
  );
  if (!session) return res.status(404).json({ success: false, message: 'Session not found' });

  // LIMIT/OFFSET tidak bisa berupa parameter; keduanya sudah dipastikan bilangan bulat.
  const [data] = await db.execute(
    `SELECT id, clean_text, raw_data, username_extracted, timestamp_extracted, sentiment_label
     FROM raw_twitter_data
     WHERE session_id = ?
     ORDER BY id
     LIMIT ${limit} OFFSET ${offset}`,
    [sessionId]
  );
  res.json({ success: true, data, pagination: { limit, offset, count: data.length } });
});

/** GET /api/raw-data/progress/:sessionId */
const getUploadProgressHandler = routeHandler('Failed to get upload progress', async (req, res) => {
  const { sessionId } = req.params;
  const [[session]] = await getDb().execute(
    `SELECT status, total_items, processed_items, valid_items, invalid_items, started_at, completed_at, created_at
     FROM data_sessions WHERE session_id = ? AND user_id = ?`,
    [sessionId, req.user.userId]
  );
  if (!session) return res.json({ status: 'not_found', message: 'Session not found' });

  const { started_at: startedAt, completed_at: completedAt } = session;
  res.json({
    success: true,
    sessionId,
    status: session.status,
    progress: {
      totalItems: session.total_items,
      processedItems: session.processed_items,
      validItems: session.valid_items,
      invalidItems: session.invalid_items,
      percentComplete: 100,
      startTime: startedAt || session.created_at,
      endTime: completedAt,
      duration: startedAt && completedAt ? Math.round((completedAt - startedAt) / 1000) : null
    }
  });
});

/** DELETE /api/raw-data/session/:sessionId — beserta data dan riwayat analisisnya. */
const deleteSessionHandler = routeHandler('Failed to delete session', async (req, res) => {
  const { sessionId } = req.params;
  const deleted = {};
  for (const table of ['raw_twitter_data', 'analysis_history', 'data_sessions']) {
    const [result] = await getDb().execute(
      `DELETE FROM ${table} WHERE user_id = ? AND session_id = ?`, [req.user.userId, sessionId]
    );
    deleted[table] = result.affectedRows;
  }
  if (!deleted.raw_twitter_data && !deleted.data_sessions) {
    return res.status(404).json({ error: 'Session not found' });
  }
  res.json({
    success: true,
    message: `Deleted session ${sessionId} with ${deleted.raw_twitter_data} items and ${deleted.analysis_history} analysis records`
  });
});

// ── Baris data ──────────────────────────────────────────────────────────────

/** Baris data milik pengguna; undefined bila tidak ada atau milik orang lain. */
async function findOwnItem(itemId, userId) {
  const [[item]] = await getDb().execute(
    `SELECT rtd.id, rtd.session_id
     FROM raw_twitter_data rtd
     JOIN data_sessions ds ON ds.session_id = rtd.session_id
     WHERE rtd.id = ? AND ds.user_id = ?`,
    [itemId, userId]
  );
  return item;
}

/** PUT /api/raw-data/item/:itemId */
const updateRawDataItemHandler = routeHandler('Failed to update item', async (req, res) => {
  const text = typeof req.body.clean_text === 'string' ? req.body.clean_text.trim() : '';
  if (!text) return res.status(400).json({ success: false, message: 'Text is required' });

  const item = await findOwnItem(req.params.itemId, req.user.userId);
  if (!item) return res.status(404).json({ success: false, message: 'Item not found' });

  await getDb().execute('UPDATE raw_twitter_data SET clean_text = ?, updated_at = NOW() WHERE id = ?', [text, item.id]);
  res.json({ success: true, message: 'Item updated successfully' });
});

/** DELETE /api/raw-data/item/:itemId */
const deleteRawDataItemHandler = routeHandler('Failed to delete item', async (req, res) => {
  const item = await findOwnItem(req.params.itemId, req.user.userId);
  if (!item) return res.status(404).json({ success: false, message: 'Item not found' });

  const db = getDb();
  await db.execute('DELETE FROM raw_twitter_data WHERE id = ?', [item.id]);
  await db.execute(
    `UPDATE data_sessions
     SET total_items = (SELECT COUNT(*) FROM raw_twitter_data WHERE session_id = ?)
     WHERE session_id = ?`,
    [item.session_id, item.session_id]
  );
  res.json({ success: true, message: 'Item deleted successfully' });
});

module.exports = {
  getSessionsHandler,
  getSessionDataHandler,
  viewSessionDataHandler,
  getUploadProgressHandler,
  deleteSessionHandler,
  updateRawDataItemHandler,
  deleteRawDataItemHandler
};
