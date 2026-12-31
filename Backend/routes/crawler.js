const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const {
  MAX_TARGET, requireXSession, submitCrawlJobs, resumeCrawlJob, cancelCrawlJob, stopAllJobs, getJobStatus, getUserJobs
} = require('../utils/job-queue');
const { getDb } = require('../config/mysql-database');
const { sendExcel, crawlerTweetToRow, toIso } = require('../utils/excelResponse');

const parseCrawlerConfig = (config) => {
  if (!config) return {};
  if (typeof config === 'string') {
    try {
      return JSON.parse(config);
    } catch {
      return {};
    }
  }
  return config;
};

const ERROR_STATUS = { LOGIN_REQUIRED: 400, TOO_MANY_JOBS: 409, JOB_ALREADY_RUNNING: 409, SERVER_BUSY: 429 };

function sendCrawlError(res, error, fallback) {
  const status = ERROR_STATUS[error.code] || 500;
  const message = status === 500 ? fallback : error.message;
  if (status === 500) console.error(fallback, error);
  res.status(status).json({ success: false, error: message, message, code: status === 500 ? undefined : error.code });
}

/** Tanggal kalender YYYY-MM-DD yang benar-benar ada. */
const isDay = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value).toJSON()?.slice(0, 10) === value;

const MAX_RANGES = 240;

function rangeError(range) {
  if (!range || typeof range !== 'object') return 'Rentang tanggal tidak valid';
  const { sinceDate, untilDate } = range;
  if (sinceDate && !isDay(sinceDate)) return 'Tanggal awal tidak valid';
  if (untilDate && !isDay(untilDate)) return 'Tanggal akhir tidak valid';
  return sinceDate && untilDate && sinceDate > untilDate ? 'Tanggal awal harus sebelum tanggal akhir' : null;
}

/**
 * Mulai crawl. Satu job per rentang di `ranges` (atau satu job dari sinceDate/untilDate).
 * POST /api/crawler/start
 */
router.post('/start', async (req, res) => {
  try {
    const userId = req.user.userId;
    const { collectionId, batchId = null } = req.body;
    const ranges = req.body.ranges ?? [{ sinceDate: req.body.sinceDate || null, untilDate: req.body.untilDate || null }];
    const keyword = typeof req.body.keyword === 'string' ? req.body.keyword.trim() : '';
    const targetCount = Number(req.body.targetCount ?? 100);

    const invalid =
      (keyword.length < 2 || keyword.length > 255) ? 'Kata kunci harus 2 sampai 255 karakter' :
      (!Array.isArray(ranges) || !ranges.length || ranges.length > MAX_RANGES) ? 'Rentang tanggal tidak valid' :
      (batchId !== null && !/^[\w-]{8,64}$/.test(batchId)) ? 'batchId tidak valid' :
      ranges.map(rangeError).find(Boolean) ||
      ((!Number.isInteger(targetCount) || targetCount < 10 || targetCount > MAX_TARGET)
        ? `Target harus 10 sampai ${MAX_TARGET} tweet per job` : null);
    if (invalid) return res.status(400).json({ error: invalid, message: invalid });

    // Pencarian X mewajibkan login, jadi lebih baik ditolak sekarang daripada gagal di antrean.
    await requireXSession(userId);

    // Auto-create a collection if none provided
    let resolvedCollectionId = collectionId || null;
    if (!resolvedCollectionId) {
      const db = getDb();
      resolvedCollectionId = uuidv4();
      await db.execute(
        `INSERT INTO crawler_collections (user_id, collection_id, name, keywords, status)
         VALUES (?, ?, ?, ?, 'active')`,
        [userId, resolvedCollectionId, `${keyword} — ${new Date().toLocaleDateString('id-ID')}`, keyword]
      );
    }

    const { jobIds, created } = await submitCrawlJobs(userId, keyword, targetCount, {
      ranges, collectionId: resolvedCollectionId, batchId
    });

    if (created) {
      req.app.locals.io?.to(`user:${userId}`).emit('crawler:job_started', {
        jobId: jobIds[0], userId, keyword, targetCount, ...ranges[0], status: 'queued'
      });
    }

    return res.json({ success: true, message: 'Crawling job started', jobId: jobIds[0], jobIds, status: 'queued' });

  } catch (error) {
    sendCrawlError(res, error, 'Gagal memulai crawling');
  }
});

/**
 * Get job status and progress
 * GET /api/crawler/status/:jobId
 */
router.get('/status/:jobId', async (req, res) => {
  try {
    const userId = req.user.userId;
    const { jobId } = req.params;
    
    const job = await getJobStatus(jobId, userId);
    
    if (!job) {
      return res.status(404).json({ error: 'Job not found', message: 'Job not found' });
    }
    
    const jobConfig = parseCrawlerConfig(job.config);
    res.json({
      success: true,
      job: {
        jobId: job.job_id,
        keyword: job.keyword,
        status: job.status,
        targetCount: job.target_count,
        collectedCount: job.collected_count || 0,
        failedCount: job.failed_count || 0,
        statusMessage: job.status_message,
        lastError: job.last_error,
        estimatedTimeRemaining: job.estimated_time_remaining,
        progress: Math.round(((job.collected_count || 0) / job.target_count) * 100),
        sinceDate: jobConfig.sinceDate || null,
        untilDate: jobConfig.untilDate || null,
        startedAt: job.started_at,
        completedAt: job.completed_at,
        createdAt: job.created_at
      }
    });
    
  } catch (error) {
    console.error('Error getting job status:', error);
    res.status(500).json({ error: 'Failed to get job status', details: error.message });
  }
});

/**
 * Get all jobs for user
 * GET /api/crawler/jobs
 */
router.get('/jobs', async (req, res) => {
  try {
    const userId = req.user.userId;
    const { limit = 20, collectionId } = req.query;

    const jobs = await getUserJobs(userId, parseInt(limit), collectionId || null);
    
    const formattedJobs = jobs.map(job => {
      const cfg = parseCrawlerConfig(job.config);
      const isDone = ['completed','failed','cancelled','suspended'].includes(job.status);
      const sinceDate = job.since_date
        ? new Date(job.since_date).toISOString().slice(0, 10)
        : (cfg.sinceDate || null);
      const untilDate = job.until_date
        ? new Date(job.until_date).toISOString().slice(0, 10)
        : (cfg.untilDate || null);
      return {
        jobId: job.job_id,
        keyword: job.keyword,
        status: job.status,
        targetCount: job.target_count,
        collectedCount: job.collected_count || 0,
        progress: Math.round(((job.collected_count || 0) / job.target_count) * 100),
        statusMessage: job.status_message || null,
        sinceDate,
        untilDate,
        createdAt: job.created_at,
        updatedAt: job.updated_at || null,
        completedAt: isDone ? (job.completed_at || job.updated_at || null) : null
      };
    });
    
    res.json({
      success: true,
      total: formattedJobs.length,
      jobs: formattedJobs
    });
    
  } catch (error) {
    console.error('Error getting user jobs:', error);
    res.status(500).json({ error: 'Failed to get jobs', details: error.message });
  }
});

/**
 * Get crawler statistics for user
 * GET /api/crawler/stats
 */
router.get('/stats', async (req, res) => {
  try {
    const userId = req.user.userId;
    const db = getDb();
    
    const [stats] = await db.execute(`
      SELECT
        COUNT(*) as totalJobs,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completedJobs,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failedJobs,
        SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) as processingJobs,
        SUM(collected_count) as totalTweetsCollected,
        AVG(collected_count) as avgTweetsPerJob
      FROM crawler_jobs
      WHERE user_id = ?
    `, [userId]);
    
    const [processingJob] = await db.execute(`
      SELECT j.job_id, j.keyword, p.total_collected, j.target_count, p.status_message
      FROM crawler_jobs j
      LEFT JOIN crawler_job_progress p ON j.job_id = p.job_id
      WHERE j.user_id = ? AND j.status = 'processing'
      LIMIT 1
    `, [userId]);
    
    res.json({
      success: true,
      stats: {
        totalJobs: stats[0].totalJobs || 0,
        completedJobs: stats[0].completedJobs || 0,
        failedJobs: stats[0].failedJobs || 0,
        processingJobs: stats[0].processingJobs || 0,
        totalTweetsCollected: stats[0].totalTweetsCollected || 0,
        avgTweetsPerJob: Math.round(stats[0].avgTweetsPerJob || 0)
      },
      currentJob: processingJob[0] ? {
        jobId: processingJob[0].job_id,
        keyword: processingJob[0].keyword,
        collectedCount: processingJob[0].total_collected || 0,
        targetCount: processingJob[0].target_count,
        statusMessage: processingJob[0].status_message,
        progress: Math.round(((processingJob[0].total_collected || 0) / processingJob[0].target_count) * 100)
      } : null
    });
    
  } catch (error) {
    console.error('Error getting crawler stats:', error);
    res.status(500).json({ error: 'Failed to get stats', details: error.message });
  }
});

/**
 * Cancel a crawling job
 * POST /api/crawler/cancel/:jobId
 */
router.post('/cancel/:jobId', async (req, res) => {
  try {
    const userId = req.user.userId;
    const { jobId } = req.params;
    const db = getDb();
    
    // Verify job ownership
    const [job] = await db.execute(`
      SELECT status FROM crawler_jobs WHERE job_id = ? AND user_id = ?
    `, [jobId, userId]);
    
    if (job.length === 0) {
      return res.status(404).json({ error: 'Job not found', message: 'Job not found' });
    }
    
    if (!['queued', 'processing'].includes(job[0].status)) {
      return res.status(400).json({ error: 'Job ini sudah tidak berjalan', message: 'Job ini sudah tidak berjalan' });
    }

    await cancelCrawlJob(jobId);
    req.app.locals.io?.to(`user:${userId}`).emit('crawler:job_cancelled', { jobId, userId });

    res.json({
      success: true,
      message: 'Job cancelled successfully'
    });
    
  } catch (error) {
    console.error('Error cancelling job:', error);
    res.status(500).json({ error: 'Failed to cancel job', details: error.message });
  }
});

/**
 * Force-stop ALL queued and active jobs for the current user.
 * POST /api/crawler/stop-all
 */
router.post('/stop-all', async (req, res) => {
  try {
    const userId = req.user.userId;
    const { cancelled } = await stopAllJobs(userId);

    const io = req.app.locals.io;
    if (io) io.to(`user:${userId}`).emit('crawler:queue_stopped', { userId, cancelled });

    res.json({ success: true, cancelled });
  } catch (error) {
    console.error('Error stopping all jobs:', error);
    res.status(500).json({ error: 'Failed to stop all jobs', details: error.message });
  }
});

/**
 * Restart a failed/suspended crawling job
 * POST /api/crawler/resume/:jobId
 */
router.post('/resume/:jobId', async (req, res) => {
  try {
    const userId = req.user.userId;
    const { jobId } = req.params;
    const db = getDb();

    // Verify job ownership
    const [jobs] = await db.execute(
      'SELECT job_id, status, keyword, target_count, collected_count FROM crawler_jobs WHERE job_id = ? AND user_id = ?',
      [jobId, userId]
    );
    if (jobs.length === 0) return res.status(404).json({ error: 'Job not found', message: 'Job not found' });

    const job = jobs[0];
    const canRestart = ['failed', 'suspended', 'error', 'cancelled'].includes(job.status);
    if (!canRestart) {
      return res.status(400).json({
        error: `Tidak bisa restart job dengan status '${job.status}'`,
        message: `Tidak bisa restart job dengan status '${job.status}'`
      });
    }

    if (job.collected_count >= job.target_count) {
      return res.status(400).json({ error: 'Target job ini sudah tercapai', message: 'Target job ini sudah tercapai' });
    }

    await requireXSession(userId);
    await resumeCrawlJob(jobId);

    res.json({ success: true, message: 'Job dilanjutkan', jobId, collectedCount: job.collected_count });
  } catch (error) {
    sendCrawlError(res, error, 'Gagal melanjutkan job');
  }
});

/**
 * Export job tweets as Excel
 * GET /api/crawler/jobs/:jobId/export/excel
 */
router.get('/jobs/:jobId/export/excel', async (req, res) => {
  try {
    const userId = req.user.userId;
    const { jobId } = req.params;
    const db = getDb();

    const [jobs] = await db.execute(
      'SELECT job_id, keyword, config FROM crawler_jobs WHERE job_id = ? AND user_id = ?',
      [jobId, userId]
    );
    if (jobs.length === 0) {
      return res.status(404).json({ error: 'Job not found', message: 'Job not found' });
    }

    const job = jobs[0];
    const config = typeof job.config === 'string' ? JSON.parse(job.config) : (job.config || {});
    const collectionId = config.collectionId || null;

    let rows = [];

    if (collectionId) {
      const [collections] = await db.execute(
        'SELECT id FROM crawler_collections WHERE collection_id = ? AND user_id = ?',
        [collectionId, userId]
      );
      if (collections.length > 0) {
        const collectionPk = collections[0].id;
        const [tweets] = await db.execute(
          `SELECT tweet_id, text, username, created_at_tweet, url, likes, retweets, replies,
                  sentiment_label, manual_label, notes, imported_at
           FROM crawler_tweets WHERE user_id = ? AND collection_id = ? ORDER BY imported_at ASC`,
          [userId, collectionPk]
        );
        rows = tweets.map(crawlerTweetToRow);
      }
    }

    if (rows.length === 0) {
      const sessionId = `crawler_${jobId}`;
      const [items] = await db.execute(
        `SELECT raw_data, clean_text, username_extracted, timestamp_extracted
         FROM raw_twitter_data WHERE user_id = ? AND session_id = ? ORDER BY id ASC`,
        [userId, sessionId]
      );
      rows = items.map((item, i) => {
        let parsedRaw = {};
        try { parsedRaw = JSON.parse(item.raw_data); } catch {}
        return {
          No: i + 1,
          tweet_id: parsedRaw.id || parsedRaw.tweetId || '',
          text: item.clean_text || parsedRaw.text || '',
          username: item.username_extracted || parsedRaw.username || '',
          created_at: toIso(item.timestamp_extracted),
          url: parsedRaw.url || '',
          likes: parsedRaw.likes || parsedRaw.likeCount || 0,
          retweets: parsedRaw.retweets || parsedRaw.retweetCount || 0,
          replies: parsedRaw.replies || parsedRaw.replyCount || 0,
          sentiment_label: '',
          notes: ''
        };
      });
    }

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Tidak ada tweet untuk job ini', message: 'Tidak ada tweet untuk job ini' });
    }

    const safeKeyword = job.keyword.replace(/[^a-z0-9_\-]/gi, '_');
    sendExcel(res, rows, {
      sheetName: 'Tweets',
      filename: `crawler_${safeKeyword}_${jobId.substring(0, 8)}.xlsx`
    });
  } catch (error) {
    console.error('Error exporting job to Excel:', error);
    res.status(500).json({ error: 'Failed to export job data', details: error.message });
  }
});

module.exports = router;