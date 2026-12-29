const { getDb } = require('../config/mysql-database');
const { autoCreateValidationSample } = require('./analysisValidation');
const { runBatchAnalysis } = require('../utils/pythonRunner');
const SentimentWorkerPool = require('../utils/SentimentWorkerPool');

const SENTIMENTS = ['Positive', 'Negative', 'Neutral'];
const TEST_SPLITS = [0, 0.1, 0.2, 0.3];
const MIN_INSET_SAMPLES = 30;
const MIN_LIBRARY_SAMPLES = 15;
const UPDATE_CHUNK_SIZE = 500;

// Progres analisis per sesi. Dibuang satu jam setelah selesai; hasil lengkapnya ada di database.
const PROGRESS_TTL_MS = 60 * 60 * 1000;
const progressStore = new Map();
const libraryProgressKey = (sessionId) => `${sessionId}_library`;

const isProduction = () => process.env.NODE_ENV === 'production';
const resolveTestSplit = (value) => (TEST_SPLITS.includes(Number(value)) ? Number(value) : 0.2);
const capitalize = (label) => label.charAt(0).toUpperCase() + label.slice(1).toLowerCase();

// ── Worker pool ─────────────────────────────────────────────────────────────

let workerPoolPromise = null;

/** Pool dibuat sekali saja, juga bila dua analisis dimulai bersamaan. Null bila Python gagal dijalankan. */
function getWorkerPool() {
  if (!workerPoolPromise) {
    const pool = new SentimentWorkerPool();
    workerPoolPromise = pool.initialize().then(() => pool).catch(async (error) => {
      console.error('Worker pool gagal dibuat, memakai skrip batch:', error.message);
      workerPoolPromise = null;
      await pool.shutdown();
      return null;
    });
  }
  return workerPoolPromise;
}

// ── Langkah bersama untuk semua metode ──────────────────────────────────────

/** Evaluasi model. Kegagalan di sini tidak membatalkan analisis. */
async function evaluateModel(trainingData, testSplit, label) {
  try {
    return await runBatchAnalysis(trainingData, { testSplit, timeoutMs: 300000 });
  } catch (error) {
    console.warn(`[${label}] Metrik model tidak dapat dihitung:`, error.message);
    return { trainingMetrics: null, testMetrics: null, baselineTestMetrics: null };
  }
}

/**
 * Prediksi semua baris per batch.
 * @returns {Promise<{id: number, prediction: {label: string, confidence: number}}[]>}
 */
async function predictRows(rows, trainingData, progress) {
  const texts = rows.map((row) => row.clean_text || '');
  const pool = await getWorkerPool();

  if (!pool) {
    const { predictions } = await runBatchAnalysis(trainingData, { texts, testSplit: 0, timeoutMs: 600000 });
    if (predictions.length !== rows.length) throw new Error('Jumlah hasil prediksi tidak sesuai jumlah data');
    progress.processedItems = rows.length;
    return rows.map((row, i) => ({ id: row.id, prediction: predictions[i] }));
  }

  const results = [];
  const { batchSize } = progress;
  for (let start = 0; start < rows.length; start += batchSize * pool.poolSize) {
    if (progress.status === 'cancelled') break;

    const starts = Array.from({ length: pool.poolSize }, (_, i) => start + i * batchSize)
      .filter((offset) => offset < rows.length);
    const batches = await Promise.all(
      starts.map((offset) => pool.predict(trainingData, texts.slice(offset, offset + batchSize)))
    );
    batches.forEach((predictions, b) => predictions.forEach((prediction, i) => {
      results.push({ id: rows[starts[b] + i].id, prediction });
    }));

    progress.processedItems = results.length;
    progress.currentBatch += batches.length;
    progress.lastUpdate = new Date();
  }
  return results;
}

async function savePredictions(db, userId, sessionId, results) {
  for (let i = 0; i < results.length; i += UPDATE_CHUNK_SIZE) {
    const chunk = results.slice(i, i + UPDATE_CHUNK_SIZE);
    const cases = chunk.map(() => 'WHEN ? THEN ?').join(' ');
    await db.execute(
      `UPDATE raw_twitter_data
       SET predicted_sentiment = CASE id ${cases} END,
           prediction_confidence = CASE id ${cases} END
       WHERE id IN (${chunk.map(() => '?').join(', ')}) AND user_id = ? AND session_id = ?`,
      [
        ...chunk.flatMap(({ id, prediction }) => [id, capitalize(prediction.label)]),
        ...chunk.flatMap(({ id, prediction }) => [id, prediction.confidence]),
        ...chunk.map(({ id }) => id),
        userId, sessionId
      ]
    );
  }
}

function countSentiments(results) {
  const counts = { positive: 0, negative: 0, neutral: 0 };
  results.forEach(({ prediction }) => { counts[prediction.label.toLowerCase()]++; });
  return counts;
}

/** Tandai sesi sedang diproses dan daftarkan progresnya. */
async function startAnalysis(db, { userId, sessionId, key, type, rows, trainingData, batchSize, extra }) {
  await db.execute(
    `UPDATE data_sessions SET status = 'processing', analysis_type = ?, training_samples = ?
     WHERE session_id = ? AND user_id = ?`,
    [type, trainingData.length, sessionId, userId]
  );
  const now = new Date();
  const progress = {
    status: 'processing',
    userId,
    totalItems: rows.length,
    processedItems: 0,
    currentBatch: 0,
    totalBatches: Math.ceil(rows.length / batchSize),
    batchSize,
    trainingSamples: trainingData.length,
    startTime: now,
    startedAt: now,
    lastUpdate: now,
    ...extra
  };
  progressStore.set(key, progress);
  return progress;
}

function expireProgress(key, progress) {
  setTimeout(() => {
    if (progressStore.get(key) === progress) progressStore.delete(key);
  }, PROGRESS_TTL_MS).unref();
}

/**
 * Alur inti: prediksi, evaluasi, simpan hasil, catat riwayat.
 * Mengembalikan null bila dibatalkan pengguna.
 */
async function runAnalysis(db, { userId, sessionId, key, rows, trainingData, testSplit, progress, historyType, describe, resultDetails }) {
  console.log(`[${key}] Mulai: ${trainingData.length} data latih, ${rows.length} data diprediksi`);

  const [results, metrics] = await Promise.all([
    predictRows(rows, trainingData, progress),
    evaluateModel(trainingData, testSplit, key)
  ]);

  if (progress.status === 'cancelled') {
    await db.execute(
      "UPDATE data_sessions SET status = 'uploaded' WHERE session_id = ? AND user_id = ?",
      [sessionId, userId]
    );
    console.log(`[${key}] Dibatalkan pengguna`);
    return null;
  }

  await savePredictions(db, userId, sessionId, results);

  const sentimentCounts = countSentiments(results);
  const { trainingMetrics, testMetrics, baselineTestMetrics } = metrics;
  const summary = { sentimentCounts, trainingMetrics, testMetrics, baselineTestMetrics, testSplit, ...resultDetails };
  const processingTime = Date.now() - progress.startTime;

  // Gagal mencatat riwayat tidak membatalkan hasil yang sudah tersimpan.
  try {
    const sessionName = sessionId.split('_')[0] || sessionId;
    const [{ insertId }] = await db.execute(
      `INSERT INTO analysis_history
       (user_id, session_id, session_name, analysis_type, source_description, total_items,
        processed_items, training_samples, results, status, processing_time_ms, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, NOW())`,
      [userId, sessionId, sessionName, historyType, describe(sessionName), rows.length,
       results.length, trainingData.length, JSON.stringify(summary), processingTime]
    );
    autoCreateValidationSample(insertId, userId, sessionId)
      .catch((error) => console.error(`[${key}] Sampel validasi gagal dibuat:`, error.message));
  } catch (error) {
    console.error(`[${key}] Riwayat analisis gagal disimpan:`, error.message);
  }

  await db.execute(
    `UPDATE data_sessions SET status = 'completed', processed_items = ?, completed_at = NOW()
     WHERE session_id = ? AND user_id = ?`,
    [results.length, sessionId, userId]
  );

  const completedAt = new Date();
  Object.assign(progress, summary, {
    status: 'completed',
    processedItems: results.length,
    completedAt,
    lastUpdate: completedAt
  });

  console.log(`[${key}] Selesai dalam ${(processingTime / 1000).toFixed(1)} detik:`, sentimentCounts);
  return { total: results.length, sentimentCounts, processingTime };
}

// ── Metode InSet dan label manual ───────────────────────────────────────────

const toTrainingData = (rows) => rows.map((row) => ({
  text: row.clean_text,
  label: row.sentiment_label.toLowerCase()
}));

const countLabels = (rows) => rows.reduce((counts, { sentiment_label }) => {
  counts[sentiment_label] = (counts[sentiment_label] || 0) + 1;
  return counts;
}, {});

/** Semua baris berlabel InSet jadi data latih, lalu semua baris diprediksi ulang oleh model. */
async function loadInsetData(db, userId, sessionId) {
  const [labeled] = await db.execute(
    `SELECT clean_text, sentiment_label FROM raw_twitter_data
     WHERE user_id = ? AND session_id = ? AND inset_score IS NOT NULL AND sentiment_label IS NOT NULL
     ORDER BY id`,
    [userId, sessionId]
  );
  const counts = countLabels(labeled);
  const lacking = SENTIMENTS.find((label) => (counts[label] || 0) < MIN_INSET_SAMPLES);
  if (lacking) {
    return {
      error: `Kelas "${lacking}" hanya punya ${counts[lacking] || 0} sampel InSet (butuh min ${MIN_INSET_SAMPLES}). Sesuaikan threshold atau tambah data.`,
      currentDistribution: counts
    };
  }

  const [rows] = await db.execute(
    'SELECT id, clean_text FROM raw_twitter_data WHERE user_id = ? AND session_id = ? ORDER BY id',
    [userId, sessionId]
  );
  return { trainingData: toTrainingData(labeled), rows };
}

/** Baris yang dilabeli manual jadi data latih, sisanya diprediksi. */
async function loadManualData(db, userId, sessionId) {
  const [labeled] = await db.execute(
    `SELECT clean_text, sentiment_label FROM raw_twitter_data
     WHERE user_id = ? AND session_id = ? AND is_training_sample = TRUE ORDER BY id`,
    [userId, sessionId]
  );
  const [[session]] = await db.execute(
    'SELECT total_items FROM data_sessions WHERE session_id = ? AND user_id = ?',
    [sessionId, userId]
  );
  // Minimal 20% data dilabeli, dibagi rata ke tiga kelas.
  const minPerClass = Math.max(5, Math.ceil((session?.total_items || 0) * 0.2 / 3));
  const counts = countLabels(labeled);
  if (SENTIMENTS.some((label) => (counts[label] || 0) < minPerClass)) {
    return {
      error: `Data latih kurang: butuh minimal ${minPerClass} sampel untuk tiap kelas (Positif, Negatif, Netral).`,
      currentDistribution: counts
    };
  }

  const [rows] = await db.execute(
    `SELECT id, clean_text FROM raw_twitter_data
     WHERE user_id = ? AND session_id = ? AND is_training_sample = FALSE ORDER BY id`,
    [userId, sessionId]
  );
  if (rows.length === 0) return { error: 'Tidak ada data tanpa label untuk diprediksi' };
  return { trainingData: toTrainingData(labeled), rows };
}

/**
 * Train model and predict sentiment for remaining data
 * POST /api/raw-data/analyze/:sessionId
 */
async function analyzeSentimentHandler(req, res) {
  const { userId } = req.user;
  const { sessionId } = req.params;
  let progress = null;

  try {
    const db = getDb();
    const { neutralMin, neutralMax } = req.body || {};
    const testSplit = resolveTestSplit(req.body?.testSplit);

    const [[{ insetCount }]] = await db.execute(
      `SELECT COUNT(*) AS insetCount FROM raw_twitter_data
       WHERE user_id = ? AND session_id = ? AND inset_score IS NOT NULL`,
      [userId, sessionId]
    );
    const isInsetMode = insetCount > 0;

    const data = await (isInsetMode ? loadInsetData : loadManualData)(db, userId, sessionId);
    if (data.error) return res.status(400).json(data);

    const { rows, trainingData } = data;
    progress = await startAnalysis(db, {
      userId, sessionId, key: sessionId, rows, trainingData, batchSize: 1000,
      type: isInsetMode ? 'inset' : 'manual',
      extra: { isInsetMode }
    });

    const result = await runAnalysis(db, {
      userId, sessionId, key: sessionId, rows, trainingData, testSplit, progress,
      historyType: isInsetMode ? 'library' : 'manual',
      describe: (name) => `Sentiment analysis of ${rows.length} items from ${name} dataset`,
      resultDetails: {
        isInsetMode,
        neutralMin: isInsetMode ? (neutralMin ?? -0.5) : null,
        neutralMax: isInsetMode ? (neutralMax ?? 0.5) : null
      }
    });

    if (!result) return res.json({ success: false, message: 'Analysis cancelled' });

    res.json({
      success: true,
      message: 'Sentiment analysis completed successfully',
      results: {
        totalProcessed: result.total,
        sentimentDistribution: result.sentimentCounts,
        processingTime: result.processingTime
      }
    });
  } catch (error) {
    console.error(`[${sessionId}] Analisis gagal:`, error);
    if (progress) {
      progress.status = 'failed';
      progress.error = isProduction() ? 'Analysis failed' : error.message;
      progress.lastUpdate = new Date();
      await markSessionFailed(userId, sessionId);
    }
    if (res.headersSent) return;
    res.status(500).json({
      error: 'Sentiment analysis failed',
      message: isProduction() ? 'An error occurred during analysis' : error.message
    });
  } finally {
    if (progress) expireProgress(sessionId, progress);
  }
}

/** Tanpa ini sesi yang gagal tertahan di status "processing". */
async function markSessionFailed(userId, sessionId) {
  await getDb().execute(
    "UPDATE data_sessions SET status = 'failed' WHERE session_id = ? AND user_id = ?",
    [sessionId, userId]
  ).catch((error) => console.error(`[${sessionId}] Status sesi gagal diperbarui:`, error.message));
}

// ── Metode kamus kata (word library) ────────────────────────────────────────

/** Buat contoh latih dari kata-kata kamus saat sampel berlabel belum cukup. */
function buildSyntheticSamples(wordsBySentiment) {
  return Object.entries(wordsBySentiment).flatMap(([sentiment, words]) => {
    const pick = () => words[Math.floor(Math.random() * words.length)];
    const total = Math.max(5, Math.min(10, Math.floor(words.length / 2)));
    return Array.from({ length: total }, () => ({
      text: Array.from({ length: 3 + Math.floor(Math.random() * 3) }, pick).join(' '),
      label: sentiment
    }));
  });
}

async function loadLibraryTrainingData(db, libraryId) {
  const [samples] = await db.execute(
    'SELECT tweet_text, sentiment FROM word_library_samples WHERE library_id = ?', [libraryId]
  );
  const [words] = await db.execute(
    'SELECT word, sentiment FROM word_library_words WHERE library_id = ?', [libraryId]
  );

  if (samples.length === 0 && words.length === 0) {
    return {
      error: 'Library is empty. Please add training data first.',
      hint: 'Import labeled tweets to populate the library with words and samples.'
    };
  }

  const wordsBySentiment = { positive: [], negative: [], neutral: [] };
  words.forEach(({ word, sentiment }) => wordsBySentiment[sentiment]?.push(word));
  if (Object.values(wordsBySentiment).some((list) => list.length === 0)) {
    return {
      error: 'Library needs words for all sentiment types',
      hint: 'Please ensure your library has positive, negative, and neutral words.',
      currentDistribution: Object.fromEntries(
        Object.entries(wordsBySentiment).map(([sentiment, list]) => [sentiment, list.length])
      )
    };
  }

  const trainingData = samples.map(({ tweet_text, sentiment }) => ({ text: tweet_text, label: sentiment.toLowerCase() }));
  if (samples.length < MIN_LIBRARY_SAMPLES) trainingData.push(...buildSyntheticSamples(wordsBySentiment));
  return { trainingData };
}

/**
 * Analyze sentiment using Naive Bayes with selected word library
 * POST /api/raw-data/analyze-with-library
 */
async function analyzeWithLibraryHandler(req, res) {
  try {
    const { userId } = req.user;
    const { sessionId, libraryId } = req.body;
    const testSplit = resolveTestSplit(req.body.testSplit);
    if (!sessionId || !libraryId) {
      return res.status(400).json({ error: 'Session ID and Library ID are required' });
    }

    const db = getDb();
    const [[library]] = await db.execute(
      'SELECT id, name FROM word_libraries WHERE id = ? AND user_id = ?', [libraryId, userId]
    );
    if (!library) return res.status(404).json({ error: 'Library not found' });

    const data = await loadLibraryTrainingData(db, libraryId);
    if (data.error) return res.status(400).json(data);
    const { trainingData } = data;

    const [rows] = await db.execute(
      'SELECT id, clean_text FROM raw_twitter_data WHERE user_id = ? AND session_id = ? ORDER BY id',
      [userId, sessionId]
    );
    if (rows.length === 0) {
      return res.status(400).json({
        error: 'No tweets to analyze in this session',
        hint: 'The data might not have been processed yet.'
      });
    }

    const progressKey = libraryProgressKey(sessionId);
    const details = { libraryId, libraryName: library.name };
    const progress = await startAnalysis(db, {
      userId, sessionId, key: progressKey, type: 'library', rows, trainingData, batchSize: 300,
      extra: { ...details, testSplit }
    });

    // Balas dulu, analisis berjalan di latar belakang.
    res.json({
      success: true,
      message: 'Analysis started',
      sessionId,
      progressKey,
      totalItems: rows.length,
      testSplit
    });

    runAnalysis(db, {
      userId, sessionId, key: progressKey, rows, trainingData, testSplit, progress,
      historyType: 'library',
      describe: () => `Analyzed using word library (${library.name})`,
      resultDetails: details
    }).catch(async (error) => {
      console.error(`[${progressKey}] Analisis gagal:`, error);
      progress.status = 'error';
      progress.error = isProduction() ? 'Analysis failed' : error.message;
      await markSessionFailed(userId, sessionId);
    }).finally(() => expireProgress(progressKey, progress));
  } catch (error) {
    console.error('Error in analyzeWithLibraryHandler:', error);
    res.status(500).json({ error: 'Failed to start sentiment analysis', details: error.message });
  }
}

// ── Progres dan pembatalan ──────────────────────────────────────────────────

/** Progres hanya terlihat oleh pemilik sesi. */
function findProgress(req, key) {
  const progress = progressStore.get(key);
  return progress?.userId === req.user.userId ? progress : null;
}

/**
 * Get sentiment analysis progress
 * GET /api/raw-data/analyze/:sessionId/progress
 */
function getSentimentProgressHandler(req, res) {
  res.json(findProgress(req, req.params.sessionId) || {
    status: 'not_started',
    message: 'No analysis in progress for this session'
  });
}

/**
 * Get progress for library-based analysis
 * GET /api/raw-data/library-progress/:progressKey
 */
function getLibraryAnalysisProgressHandler(req, res) {
  const progress = findProgress(req, req.params.progressKey);
  if (!progress) return res.status(404).json({ error: 'Progress data not found' });
  res.json(progress);
}

/**
 * Cancel library-based analysis
 * POST /api/raw-data/cancel-library-analysis/:progressKey
 */
function cancelLibraryAnalysisHandler(req, res) {
  const progress = findProgress(req, req.params.progressKey);
  if (!progress) return res.status(404).json({ error: 'Progress data not found' });
  if (progress.status !== 'processing') {
    return res.status(400).json({ error: `Analysis already ${progress.status}` });
  }

  progress.status = 'cancelled';
  progress.cancelledAt = new Date();
  res.json({
    success: true,
    message: 'Analysis cancelled successfully',
    processedItems: progress.processedItems,
    totalItems: progress.totalItems
  });
}

// ── Hasil dan ekspor ────────────────────────────────────────────────────────

/**
 * Get sentiment analysis results
 * GET /api/raw-data/analyze/:sessionId/results
 */
async function getAnalysisResultsHandler(req, res) {
  try {
    const userId = req.user.userId;
    const { sessionId } = req.params;
    const db = getDb();
    
    const [results] = await db.execute(`
      SELECT id, clean_text, predicted_sentiment
      FROM raw_twitter_data 
      WHERE user_id = ? AND session_id = ? AND predicted_sentiment IS NOT NULL
      ORDER BY id
    `, [userId, sessionId]);
    
    // Calculate statistics
    const sentimentCounts = results.reduce((counts, item) => {
      counts[item.predicted_sentiment] = (counts[item.predicted_sentiment] || 0) + 1;
      return counts;
    }, {});
    
    res.json({
      success: true,
      results: results,
      statistics: {
        total: results.length,
        sentimentDistribution: sentimentCounts
      }
    });
    
  } catch (error) {
    console.error('Error in getAnalysisResultsHandler:', error);
    res.status(500).json({
      error: 'Failed to get analysis results',
      details: error.message
    });
  }
}

/**
 * Export sentiment analysis results as CSV
 * GET /api/raw-data/export/:sessionId
 */
async function exportResultsHandler(req, res) {
  try {
    const userId = req.user.userId;
    const { sessionId } = req.params;
    const db = getDb();
    
    const [results] = await db.execute(`
      SELECT id, clean_text, predicted_sentiment, timestamp_extracted, username_extracted
      FROM raw_twitter_data 
      WHERE user_id = ? AND session_id = ? AND predicted_sentiment IS NOT NULL
      ORDER BY id
    `, [userId, sessionId]);
    
    if (results.length === 0) {
      return res.status(404).json({
        error: 'No analysis results found for this session'
      });
    }
    
    // Create CSV content
    const csvHeader = 'ID,Text,Sentiment,Timestamp,Username\n';
    const csvContent = results.map(row => {
      const text = (row.clean_text || '').replace(/"/g, '""');
      const timestamp = row.timestamp_extracted || '';
      const username = row.username_extracted || '';
      return `${row.id},"${text}",${row.predicted_sentiment},"${timestamp}","${username}"`;
    }).join('\n');
    
    const csv = csvHeader + csvContent;
    
    // Set headers for file download
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename=sentiment_analysis_${sessionId}.csv`);
    
    res.send(csv);
    
  } catch (error) {
    console.error('Error in exportResultsHandler:', error);
    res.status(500).json({
      error: 'Failed to export results',
      details: error.message
    });
  }
}

module.exports = {
  analyzeSentimentHandler,
  getAnalysisResultsHandler,
  getSentimentProgressHandler,
  exportResultsHandler,
  analyzeWithLibraryHandler,
  getLibraryAnalysisProgressHandler,
  cancelLibraryAnalysisHandler
};
