/** Insight satu analisis: metrik model, grafik, dan statistik kata. */
const { getDb } = require('../config/mysql-database');
const { runBatchAnalysis } = require('../utils/pythonRunner');
const { routeHandler } = require('../utils/routeHandler');
const { analyzeStatistics } = require('../utils/insightStats');
const { analyzeWords } = require('../utils/insightWords');

const TEST_SPLIT = 0.2;
const MIN_TRAINING_ROWS = 10;

function parseResults(json) {
  try {
    return JSON.parse(json || '{}') || {};
  } catch (error) {
    console.error('Hasil analisis tersimpan tidak terbaca:', error.message);
    return {};
  }
}

/** Jumlah per sentimen, dari semua format hasil yang pernah dipakai. */
function sentimentDistribution(results) {
  const counts = results.sentimentCounts || results.sentimentDistribution || results;
  const count = (key) => parseInt(counts[key.toLowerCase()] || counts[key] || 0, 10);
  return { positive: count('Positive'), negative: count('Negative'), neutral: count('Neutral') };
}

function pickModelMetrics({ testMetrics, trainingMetrics, metrics, testSplit }) {
  if (testMetrics) return { ...testMetrics, source: 'test_set', testSplit };
  const training = trainingMetrics || metrics;
  return training ? { ...training, source: 'training_set' } : null;
}

// ── Analisis lama yang belum menyimpan metrik ───────────────────────────────

async function loadTrainingData(analysis, results, userId) {
  const db = getDb();
  let rows = [];
  if (analysis.analysis_type === 'library') {
    let { libraryId } = results;
    if (!libraryId) {
      const [[largest]] = await db.execute(
        `SELECT l.id FROM word_libraries l
         JOIN word_library_samples s ON s.library_id = l.id
         WHERE l.user_id = ?
         GROUP BY l.id ORDER BY COUNT(*) DESC LIMIT 1`,
        [userId]
      );
      libraryId = largest?.id;
    }
    if (!libraryId) return [];
    [rows] = await db.execute(
      'SELECT tweet_text AS text, sentiment AS label FROM word_library_samples WHERE library_id = ?', [libraryId]
    );
  } else {
    [rows] = await db.execute(
      `SELECT clean_text AS text, sentiment_label AS label
       FROM raw_twitter_data WHERE session_id = ? AND is_training_sample = TRUE`,
      [analysis.session_id]
    );
  }
  return rows.map(({ text, label }) => ({ text, label: (label || 'neutral').toLowerCase() }));
}

/** Hitung metrik yang belum ada lalu simpan, supaya pembukaan berikutnya langsung tampil. */
async function computeMissingMetrics(analysis, results, userId) {
  try {
    const trainingData = await loadTrainingData(analysis, results, userId);
    if (trainingData.length < MIN_TRAINING_ROWS) return null;

    const { testMetrics, trainingMetrics } = await runBatchAnalysis(trainingData, { testSplit: TEST_SPLIT });
    const computed = { testMetrics, trainingMetrics, testSplit: TEST_SPLIT };
    const modelMetrics = pickModelMetrics(computed);
    if (modelMetrics) {
      await getDb().execute(
        'UPDATE analysis_history SET results = ? WHERE id = ? AND user_id = ?',
        [JSON.stringify({ ...results, ...computed }), analysis.id, userId]
      );
    }
    return modelMetrics;
  } catch (error) {
    console.error(`❌ [analysis #${analysis.id}] Metrik gagal dihitung:`, error.message);
    return null;
  }
}

/** GET /api/analysis-history/:analysisId/insights */
const getAnalysisInsightsHandler = routeHandler('Failed to load analysis insights', async (req, res) => {
  const { userId } = req.user;
  const db = getDb();

  const [[row]] = await db.execute(
    `SELECT id, session_id, session_name, analysis_type, source_description, total_items, processed_items,
            training_samples, results, status, processing_time_ms, created_at, completed_at
     FROM analysis_history WHERE id = ? AND user_id = ?`,
    [req.params.analysisId, userId]
  );
  if (!row) return res.status(404).json({ error: 'Analysis not found' });

  const { results: storedResults, ...analysis } = row;
  const results = parseResults(storedResults);
  const [data] = await db.execute(
    `SELECT clean_text, predicted_sentiment, prediction_confidence, is_training_sample, sentiment_label
     FROM raw_twitter_data WHERE session_id = ? ORDER BY id`,
    [analysis.session_id]
  );

  res.json({
    success: true,
    analysis,
    modelMetrics: pickModelMetrics(results) || await computeMissingMetrics(analysis, results, userId),
    insights: { ...analyzeStatistics(data, sentimentDistribution(results)), word_analysis: analyzeWords(data) }
  });
});

module.exports = { getAnalysisInsightsHandler };
