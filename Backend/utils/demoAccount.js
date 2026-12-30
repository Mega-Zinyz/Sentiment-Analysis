/**
 * Akun demo sekali pakai untuk pengunjung halaman depan.
 *
 * Setiap klik "Coba Demo" membuat user baru berperan 'user' yang sudah berisi
 * satu analisis selesai (data/demo_seed.json), sehingga pengunjung tidak saling
 * melihat atau menghapus data. Akun dihapus otomatis setelah DEMO_TTL_HOURS.
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { getDb } = require('../config/mysql-database');
const { maskCoarseWords } = require('./textCleaning');

const DEMO_EMAIL_DOMAIN = '@demo.invalid';
const DEMO_TTL_HOURS = 6;
const MAX_DEMO_ACCOUNTS = 100;

// Fitur yang menyentuh kredensial, akun, atau situs luar ditutup untuk akun demo.
const BLOCKED_PATHS = /^\/api\/(crawler|profile|configure-credentials|validate-credentials|credentials)(\/|$)/;

const isDemoEnabled = () => process.env.DEMO_ENABLED !== 'false';

const isDemoEmail = (email) =>
  typeof email === 'string' && email.trim().toLowerCase().endsWith(DEMO_EMAIL_DOMAIN);

function isBlockedForDemo(user, method, url) {
  if (!isDemoEmail(user.email) || method === 'GET') return false;
  return BLOCKED_PATHS.test(url.split('?')[0].toLowerCase());
}

async function createDemoAccount() {
  const db = getDb();
  const seed = require('../data/demo_seed.json');

  const [[{ total }]] = await db.execute(
    'SELECT COUNT(*) AS total FROM users WHERE email LIKE ?', [`%${DEMO_EMAIL_DOMAIN}`]
  );
  if (total >= MAX_DEMO_ACCOUNTS) {
    const error = new Error('Demo sedang penuh, coba lagi beberapa saat lagi.');
    error.status = 503;
    throw error;
  }

  const tag = crypto.randomBytes(4).toString('hex');
  const username = `demo_${tag}`;
  const email = `${username}${DEMO_EMAIL_DOMAIN}`;
  // Kata sandi acak yang tidak pernah dikirim: akun hanya bisa dipakai lewat token ini.
  const passwordHash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
  const sessionId = `${seed.sessionName}_${tag}`;
  const total_items = seed.items.length;

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [{ insertId: userId }] = await conn.execute(
      "INSERT INTO users (username, email, password_hash, role, is_active) VALUES (?, ?, ?, 'user', TRUE)",
      [username, email, passwordHash]
    );
    await conn.execute(
      `INSERT INTO data_sessions
       (user_id, session_id, session_name, status, total_items, processed_items, valid_items,
        training_samples, analysis_type, started_at, completed_at)
       VALUES (?, ?, ?, 'completed', ?, ?, ?, ?, 'inset', NOW(), NOW())`,
      [userId, sessionId, seed.sessionName, total_items, total_items, total_items, seed.trainingSamples]
    );
    await conn.query(
      `INSERT INTO raw_twitter_data
       (user_id, session_id, collected_via, raw_data, clean_text, sentiment_label,
        predicted_sentiment, prediction_confidence, inset_score) VALUES ?`,
      [seed.items.map(([rawData, cleanText, ...result]) => (
        [userId, sessionId, 'manual', maskCoarseWords(rawData), maskCoarseWords(cleanText), ...result]
      ))]
    );
    await conn.execute(
      `INSERT INTO analysis_history
       (user_id, session_id, session_name, analysis_type, source_description, total_items,
        processed_items, training_samples, results, status, processing_time_ms, completed_at)
       VALUES (?, ?, ?, 'library', ?, ?, ?, ?, ?, 'completed', ?, NOW())`,
      [userId, sessionId, seed.sessionName, `Contoh analisis ${total_items} teks`, total_items,
       total_items, seed.trainingSamples, JSON.stringify(seed.results), seed.processingTimeMs]
    );

    await conn.commit();
    return { id: userId, username, email, role: 'user' };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function cleanupDemoAccounts() {
  try {
    // Data milik user ikut terhapus lewat ON DELETE CASCADE.
    const [result] = await getDb().execute(
      'DELETE FROM users WHERE email LIKE ? AND created_at < DATE_SUB(NOW(), INTERVAL ? HOUR)',
      [`%${DEMO_EMAIL_DOMAIN}`, String(DEMO_TTL_HOURS)]
    );
    return result.affectedRows;
  } catch (error) {
    console.error('Gagal membersihkan akun demo:', error.message);
    return 0;
  }
}

module.exports = {
  DEMO_EMAIL_DOMAIN, DEMO_TTL_HOURS, isDemoEnabled, isDemoEmail, isBlockedForDemo, createDemoAccount, cleanupDemoAccounts
};
