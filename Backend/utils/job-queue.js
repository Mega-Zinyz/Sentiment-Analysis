const Queue = require('bull');
const { v4: uuidv4 } = require('uuid');
const winston = require('winston');
const PlaywrightCrawler = require('../crawlers/playwright-crawler');
const { getDb } = require('../config/mysql-database');

const { CrawlError, hasValidSession } = PlaywrightCrawler;

const logger = winston.createLogger({
  level: 'info',
  format: winston.format.json(),
  transports: [new winston.transports.Console()]
});

const MAX_TARGET = 500;
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 60000;
// Satu job per bulan, jadi 120 cukup untuk rentang sepuluh tahun.
const MAX_JOBS_PER_USER = Number(process.env.MAX_CRAWL_JOBS_PER_USER || 120);
const MAX_JOBS_TOTAL = Number(process.env.MAX_CRAWL_JOBS_TOTAL || 300);
const COOLDOWN_MS = Number(process.env.CRAWL_GLOBAL_COOLDOWN_MS || 30000); // jeda antar-job
const INSERT_CHUNK_SIZE = 200;

let io = null;
let queue = null;
let activeJobId = null;
let lastFinishedAt = 0;

// Job yang diminta berhenti; dibaca crawler di sela-sela scroll.
const cancelledJobs = new Set();

function setIO(socketIO) {
  io = socketIO;
}

/** Kirim event hanya ke pemilik job. */
const emit = (userId, event, data) => io?.to(`user:${userId}`).emit(`crawler:${event}`, { userId, ...data });

function createJobQueue() {
  queue ??= new Queue('tweet-crawler', {
    redis: {
      host: process.env.REDIS_HOST || 'localhost',
      port: process.env.REDIS_PORT || 6379
    }
  });
  return queue;
}

// ── Data job ────────────────────────────────────────────────────────────────

async function loadXCookies(userId) {
  const [[row]] = await getDb().execute(
    'SELECT x_cookies FROM user_api_credentials WHERE user_id = ? AND is_active = TRUE LIMIT 1', [userId]
  );
  try {
    return row?.x_cookies ? JSON.parse(row.x_cookies) : null;
  } catch {
    return null;
  }
}

async function requireXSession(userId) {
  const cookies = await loadXCookies(userId);
  if (hasValidSession(cookies)) return cookies;
  throw new CrawlError(
    'LOGIN_REQUIRED', 'Cookie X belum diatur atau sudah kedaluwarsa. Impor cookie di halaman Profil terlebih dahulu.', false
  );
}

const parseConfig = (config) => (typeof config === 'string' ? JSON.parse(config) : config) || {};

async function setJobState(jobId, status, { collected = null, message = null, error = null } = {}) {
  const db = getDb();
  await db.execute(
    `UPDATE crawler_jobs
     SET status = ?,
         collected_count = COALESCE(?, collected_count),
         started_at = IF(? = 'processing', COALESCE(started_at, NOW()), started_at),
         completed_at = IF(? = 'completed', NOW(), NULL),
         updated_at = NOW()
     WHERE job_id = ?`,
    [status, collected, status, status, jobId]
  );
  await db.execute(
    `UPDATE crawler_job_progress
     SET status_message = ?, last_error = ?, total_collected = COALESCE(?, total_collected), updated_at = NOW()
     WHERE job_id = ?`,
    [message?.slice(0, 255) ?? null, error?.slice(0, 255) ?? null, collected, jobId]
  );
}

/** Simpan tweet begitu diterima; duplikat di koleksi yang sama diabaikan database. */
async function saveTweets(userId, collectionPk, tweets) {
  const db = getDb();
  for (let i = 0; i < tweets.length; i += INSERT_CHUNK_SIZE) {
    await db.query(
      `INSERT IGNORE INTO crawler_tweets
       (tweet_id, collection_id, user_id, text, username, author_id,
        created_at_tweet, url, likes, retweets, replies, source) VALUES ?`,
      [tweets.slice(i, i + INSERT_CHUNK_SIZE).map((t) => [
        t.id, collectionPk, userId, t.text, t.username, t.authorId,
        t.created_at ? new Date(t.created_at) : null, t.url, t.likes, t.retweets, t.replies, 'crawler'
      ])]
    );
  }
  await db.execute(
    `UPDATE crawler_collections
     SET tweet_count = (SELECT COUNT(*) FROM crawler_tweets WHERE collection_id = ?), updated_at = NOW()
     WHERE id = ?`,
    [collectionPk, collectionPk]
  );
}

// ── Pemrosesan ──────────────────────────────────────────────────────────────

async function waitForCooldown(jobId) {
  const readyAt = lastFinishedAt + COOLDOWN_MS;
  while (Date.now() < readyAt && !cancelledJobs.has(jobId)) {
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** Jalankan satu job. Bila job pernah terhenti, dilanjutkan dari tweet terakhir yang tersimpan. */
async function processCrawlJob(bullJob) {
  const jobId = String(bullJob.id);
  const db = getDb();
  const [[job]] = await db.execute('SELECT * FROM crawler_jobs WHERE job_id = ?', [jobId]);
  if (!job || job.status === 'cancelled') return; // dihapus atau dibatalkan saat mengantre

  const { user_id: userId, keyword, target_count: target } = job;
  const config = parseConfig(job.config);
  const previouslyCollected = job.collected_count || 0;
  let collected = previouslyCollected;
  activeJobId = jobId;

  const report = async (message) => {
    await db.execute(
      'UPDATE crawler_job_progress SET total_collected = ?, status_message = ?, updated_at = NOW() WHERE job_id = ?',
      [collected, message, jobId]
    );
    emit(userId, 'job_progress', {
      jobId, collected, total: target, progress: Math.round((collected / target) * 100), statusMessage: message
    });
  };

  try {
    await waitForCooldown(jobId);
    if (!cancelledJobs.has(jobId)) await setJobState(jobId, 'processing', { message: 'Membuka pencarian X' });

    const [[collection]] = await db.execute(
      'SELECT id FROM crawler_collections WHERE collection_id = ? AND user_id = ?', [config.collectionId, userId]
    );
    if (!collection) throw new CrawlError('NO_COLLECTION', 'Koleksi tujuan sudah dihapus.', false);
    const [known] = await db.execute('SELECT tweet_id FROM crawler_tweets WHERE collection_id = ?', [collection.id]);

    const crawler = new PlaywrightCrawler({
      sinceDate: config.sinceDate,
      untilDate: config.untilDate,
      resumeUntil: config.resumeUntil,
      xCookies: await requireXSession(userId),
      knownIds: known.map((row) => row.tweet_id),
      isCancelled: () => cancelledJobs.has(jobId),
      onStatus: report,
      onTweets: async (tweets, state) => {
        await saveTweets(userId, collection.id, tweets);
        collected = previouslyCollected + state.collected;
        await db.execute(
          "UPDATE crawler_jobs SET collected_count = ?, config = JSON_SET(config, '$.resumeUntil', ?) WHERE job_id = ?",
          [collected, state.resumeUntil, jobId]
        );
        await report(`${collected}/${target} tweet tersimpan`);
      }
    });
    const { reason } = await crawler.crawlTweets(keyword, target - previouslyCollected);

    if (reason === 'cancelled') {
      await setJobState(jobId, 'cancelled', { collected, message: 'Dibatalkan oleh pengguna' });
      emit(userId, 'job_cancelled', { jobId, collectedCount: collected });
      return;
    }
    if (reason === 'limit') {
      throw new CrawlError('LIMIT', 'Pencarian dihentikan sementara karena terlalu panjang. Lanjutkan job untuk meneruskan.', false);
    }

    const message = {
      target: `Target ${target} tweet tercapai`,
      exhausted: collected
        ? `Semua hasil sudah diambil: X hanya menampilkan ${collected} tweet baru`
        : 'Tidak ada tweet baru untuk kata kunci dan rentang tanggal ini'
    }[reason];
    await setJobState(jobId, 'completed', { collected, message });
    emit(userId, 'job_completed', { jobId, collectedCount: collected, targetCount: target, message });
    logger.info(`Job ${jobId} selesai: ${message}`);
  } catch (error) {
    if (cancelledJobs.has(jobId)) {
      await setJobState(jobId, 'cancelled', { collected, message: 'Dibatalkan oleh pengguna' });
      return;
    }
    logger.error(`Job ${jobId} terhenti (${error.code || error.name}): ${error.message}`);

    const attempt = bullJob.attemptsMade + 1;
    if (error.retryable !== false && attempt < MAX_ATTEMPTS) {
      const message = `${error.message} Mencoba lagi (${attempt + 1}/${MAX_ATTEMPTS})`;
      await setJobState(jobId, 'queued', { collected, message, error: error.message });
      emit(userId, 'job_progress', {
        jobId, collected, total: target, progress: Math.round((collected / target) * 100), statusMessage: message
      });
      throw error; // Bull menjadwalkan percobaan berikutnya
    }

    await setJobState(jobId, collected ? 'suspended' : 'failed', { collected, message: error.message, error: error.message });
    emit(userId, 'job_failed', { jobId, collectedCount: collected, error: error.message });
    // Sudah dicatat sebagai gagal; tidak dilempar supaya Bull tidak mengulang.
  } finally {
    cancelledJobs.delete(jobId);
    activeJobId = null;
    lastFinishedAt = Date.now();
  }
}

/**
 * MySQL adalah catatan resmi, Redis hanya antrean kerja. Saat server menyala, antrean
 * dibangun ulang supaya job yang terputus langsung diteruskan dari tweet terakhirnya.
 * Ini juga membuang cookie X yang dulu disimpan versi lama di dalam data job.
 */
async function rebuildQueue() {
  await queue.obliterate({ force: true });
  const [jobs] = await getDb().execute(
    "SELECT job_id FROM crawler_jobs WHERE status IN ('queued', 'processing') ORDER BY status = 'queued', id"
  );
  for (const { job_id: jobId } of jobs) await enqueue(jobId);
  await queue.resume(); // obliterate menjeda antrean
}

async function initializeQueueProcessor() {
  createJobQueue();
  queue.on('error', (error) => logger.error(`Redis: ${error.message}`));
  queue.on('failed', (job, error) => logger.warn(`Percobaan job ${job.id} gagal: ${error.message}`));
  await rebuildQueue().catch((error) => logger.error(`Antrean gagal dibangun ulang: ${error.message}`));
  queue.process(1, processCrawlJob);
}

// ── Perintah dari API ───────────────────────────────────────────────────────

const enqueue = (jobId) => createJobQueue().add({}, {
  jobId,
  attempts: MAX_ATTEMPTS,
  backoff: { type: 'exponential', delay: RETRY_DELAY_MS },
  removeOnComplete: true,
  removeOnFail: true
});

/**
 * Buat satu job per rentang tanggal, semuanya atau tidak sama sekali.
 * `batchId` dari klien membuat pengiriman ulang (koneksi putus) mengembalikan job yang sama, bukan job ganda.
 * @returns {Promise<{jobIds: string[], created: boolean}>}
 */
async function submitCrawlJobs(userId, keyword, targetCount, { ranges, collectionId, batchId = null }) {
  const conn = await getDb().getConnection();
  const jobIds = [];
  try {
    await conn.beginTransaction();
    // Kunci baris pengguna supaya dua pengiriman bersamaan diproses bergantian.
    await conn.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [userId]);

    if (batchId) {
      const [existing] = await conn.execute(
        "SELECT job_id FROM crawler_jobs WHERE user_id = ? AND JSON_UNQUOTE(JSON_EXTRACT(config, '$.batchId')) = ? ORDER BY id",
        [userId, batchId]
      );
      if (existing.length) {
        await conn.rollback();
        return { jobIds: existing.map((row) => row.job_id), created: false };
      }
    }

    const [[active]] = await conn.execute(
      `SELECT COUNT(*) AS total, COALESCE(SUM(user_id = ?), 0) AS mine
       FROM crawler_jobs WHERE status IN ('queued', 'processing')`,
      [userId]
    );
    if (Number(active.mine) + ranges.length > MAX_JOBS_PER_USER) {
      throw new CrawlError(
        'TOO_MANY_JOBS',
        `Maksimal ${MAX_JOBS_PER_USER} job boleh menunggu sekaligus (sekarang ${Number(active.mine)}, diminta ${ranges.length}). Perpendek rentang atau tunggu sebagian selesai.`,
        false
      );
    }
    if (Number(active.total) + ranges.length > MAX_JOBS_TOTAL) {
      throw new CrawlError('SERVER_BUSY', 'Server sedang sibuk dengan crawl lain. Coba lagi beberapa saat lagi.', false);
    }

    for (const { sinceDate = null, untilDate = null } of ranges) {
      const jobId = uuidv4();
      const config = JSON.stringify({ sinceDate, untilDate, collectionId, ...(batchId && { batchId }) });
      await conn.execute(
        `INSERT INTO crawler_jobs (job_id, user_id, keyword, target_count, status, config, since_date, until_date)
         VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)`,
        [jobId, userId, keyword, targetCount, config, sinceDate, untilDate]
      );
      await conn.execute(
        "INSERT INTO crawler_job_progress (job_id, user_id, status_message) VALUES (?, ?, 'Menunggu giliran')", [jobId, userId]
      );
      jobIds.push(jobId);
    }
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
  for (const jobId of jobIds) await enqueue(jobId);
  return { jobIds, created: true };
}

/** Teruskan job yang terhenti, tanpa mengulang tweet yang sudah tersimpan. */
async function resumeCrawlJob(jobId) {
  if (activeJobId === jobId) {
    throw new CrawlError('JOB_ALREADY_RUNNING', 'Job masih dalam proses berhenti. Coba lagi sebentar lagi.', false);
  }
  cancelledJobs.delete(jobId);
  await (await createJobQueue().getJob(jobId))?.remove();
  await setJobState(jobId, 'queued', { message: 'Menunggu giliran' });
  await enqueue(jobId);
}

async function cancelCrawlJob(jobId, by = 'pengguna') {
  const running = activeJobId === jobId;
  if (running) cancelledJobs.add(jobId); // crawler berhenti di pengecekan berikutnya
  // Dicatat sekarang juga, supaya job tidak hidup lagi bila server mati sebelum crawler berhenti.
  await setJobState(jobId, 'cancelled', { message: `Dibatalkan oleh ${by}` });
  if (running) return;
  // Bila penghapusan dari antrean kalah cepat, processCrawlJob membaca status 'cancelled'.
  await createJobQueue().getJob(jobId).then((job) => job?.remove())
    .catch((error) => logger.warn(`Job ${jobId} tidak dapat dihapus dari antrean: ${error.message}`));
}

/** Hentikan semua job milik `userId`, atau milik semua pengguna bila dikosongkan. */
async function stopAllJobs(userId = null, by = 'pengguna') {
  const [jobs] = await getDb().execute(
    "SELECT job_id FROM crawler_jobs WHERE status IN ('queued', 'processing') AND user_id = COALESCE(?, user_id)",
    [userId]
  );
  for (const { job_id: jobId } of jobs) await cancelCrawlJob(jobId, by);
  return { cancelled: jobs.length };
}

/**
 * Get job status
 */
async function getJobStatus(jobId, userId) {
  try {
    const db = getDb();
    
    const [job] = await db.execute(`
      SELECT j.*, p.total_collected, p.status_message, p.last_error
      FROM crawler_jobs j
      LEFT JOIN crawler_job_progress p ON j.job_id = p.job_id
      WHERE j.job_id = ? AND j.user_id = ?
    `, [jobId, userId]);
    
    if (job.length === 0) {
      return null;
    }
    
    return job[0];
  } catch (error) {
    logger.error('Error getting job status:', error);
    throw error;
  }
}

/**
 * Get all jobs for user
 */
async function getUserJobs(userId, limit = 20, collectionId = null) {
  const numericUserId = Number(userId);
  let numericLimit = Number(limit);

  if (isNaN(numericUserId) || numericUserId <= 0) {
    logger.error('Invalid or missing userId for getUserJobs', { userId });
    throw new Error('Invalid user ID provided.');
  }

  if (isNaN(numericLimit) || numericLimit <= 0) {
    logger.warn('Invalid limit provided for getUserJobs, defaulting to 20.', { limit });
    numericLimit = 20;
  }

  try {
    const db = getDb();

    const conditions = ['j.user_id = ?'];
    const params = [numericUserId];

    if (collectionId) {
      conditions.push(`JSON_UNQUOTE(JSON_EXTRACT(j.config, '$.collectionId')) = ?`);
      params.push(collectionId);
    }

    const query = `
      SELECT
        j.*,
        j.since_date,
        j.until_date,
        p.total_collected,
        p.status_message,
        p.last_error
      FROM crawler_jobs j
      LEFT JOIN crawler_job_progress p ON j.job_id = p.job_id
      WHERE ${conditions.join(' AND ')}
      -- Kiriman terbaru di atas; di dalam satu kiriman urut seperti dikerjakan (bulan demi bulan).
      ORDER BY MAX(j.id) OVER (
        PARTITION BY COALESCE(JSON_UNQUOTE(JSON_EXTRACT(j.config, '$.batchId')), j.job_id)
      ) DESC, j.id
      LIMIT ${numericLimit}
    `;

    const [jobs] = await db.execute(query, params);

    return jobs || [];

  } catch (error) {
    logger.error('SQL Error in getUserJobs', { 
      errorMessage: error.message, 
      sqlState: error.sqlState,
      params: { userId, limit }
    });
    throw error;
  }
}

async function cleanupResources() {
  await queue?.close().catch(() => {});
}

process.once('SIGTERM', cleanupResources);
process.once('SIGINT', cleanupResources);

module.exports = {
  MAX_TARGET,
  createJobQueue,
  initializeQueueProcessor,
  requireXSession,
  submitCrawlJobs,
  resumeCrawlJob,
  cancelCrawlJob,
  stopAllJobs,
  getJobStatus,
  getUserJobs,
  setIO
};
