/** Statistik dan data grafik untuk halaman insight. Semua fungsi murni, tanpa akses database. */
const SENTIMENTS = ['positive', 'negative', 'neutral'];
const LABELS = ['Positif', 'Negatif', 'Netral'];
const COLORS = ['#237a4b', '#b3372b', '#8a94a3'];
const FILLS = ['rgba(35, 122, 75, 0.1)', 'rgba(179, 55, 43, 0.1)', 'rgba(138, 148, 163, 0.1)'];
const TREND_BATCH_SIZE = 1000;
const LENGTH_BINS = 20;

const NO_CONFIDENCE = { message: 'No confidence scores available' };

const sum = (values) => values.reduce((total, value) => total + value, 0);
const mean = (values) => (values.length ? sum(values) / values.length : 0);
const ascending = (values) => [...values].sort((a, b) => a - b);

/** Ringkasan sebaran nilai; nilai kosong menghasilkan 0. */
function summarize(values) {
  const sorted = ascending(values);
  return {
    min: sorted[0] || 0,
    max: sorted[sorted.length - 1] || 0,
    mean: mean(sorted),
    median: sorted[Math.floor(sorted.length / 2)] || 0
  };
}

function standardDeviation(values) {
  const average = mean(values);
  return Math.sqrt(mean(values.map((value) => (value - average) ** 2)));
}

/** MySQL mengirim DECIMAL sebagai teks, jadi diubah ke angka dulu sebelum dihitung. */
const confidenceOf = (row) => Number(row.prediction_confidence) || 0;
const confidences = (rows) => rows.map(confidenceOf).filter((score) => score > 0);
const lengths = (rows) => rows.map((row) => (row.clean_text || '').length);

/** Jumlah label per sentimen, dengan urutan yang sama seperti SENTIMENTS. */
function countSentiments(labels) {
  const normalized = labels.map((label) => label?.toLowerCase());
  return SENTIMENTS.map((sentiment) => normalized.filter((label) => label === sentiment).length);
}

/** Hitung berapa kali setiap kunci muncul. */
function tally(keys) {
  const counts = {};
  for (const key of keys) counts[key] = (counts[key] || 0) + 1;
  return counts;
}

function histogram(values, binCount, binSize) {
  const bins = Array(binCount).fill(0);
  for (const value of values) bins[Math.min(Math.floor(value / binSize), binCount - 1)]++;
  return bins;
}

const barChart = (labels, datasets) => ({
  type: 'bar',
  labels,
  datasets: datasets.map(({ label, data, color, border = color }) => (
    { label, data, backgroundColor: color, borderColor: border, borderWidth: 1 }
  ))
});

// ── Statistik ringkas ───────────────────────────────────────────────────────

function accuracyMetrics(rows) {
  const trainingSamples = rows.filter((row) => row.is_training_sample).length;
  if (!trainingSamples) return { message: 'No training data available for accuracy calculation' };
  return {
    training_samples: trainingSamples,
    prediction_samples: rows.length - trainingSamples,
    average_confidence: mean(rows.map(confidenceOf))
  };
}

function confidenceStats(rows) {
  const scores = ascending(confidences(rows));
  return scores.length ? { ...summarize(scores), std_dev: standardDeviation(scores) } : NO_CONFIDENCE;
}

// ── Grafik ──────────────────────────────────────────────────────────────────

const sentimentPie = (distribution) => ({
  type: 'pie',
  labels: LABELS,
  datasets: [{
    data: SENTIMENTS.map((sentiment) => distribution[sentiment]), backgroundColor: COLORS, borderWidth: 2
  }]
});

const confidenceHistogram = (rows) => barChart(
  Array.from({ length: 10 }, (_, i) => `${(i / 10).toFixed(1)}-${((i + 1) / 10).toFixed(1)}`),
  [{
    label: 'Number of Predictions',
    data: histogram(confidences(rows).map((score) => score * 10), 10, 1),
    color: '#1f5182'
  }]
);

function textLengthDistribution(rows) {
  const values = lengths(rows);
  const binSize = Math.ceil(summarize(values).max / LENGTH_BINS) || 1;
  return barChart(
    Array.from({ length: LENGTH_BINS }, (_, i) => `${i * binSize}-${(i + 1) * binSize}`),
    [{ label: 'Number of Texts', data: histogram(values, LENGTH_BINS, binSize), color: '#7fa3c4' }]
  );
}

/** Tren sentimen per 1.000 baris, mengikuti urutan data. */
function sentimentOverTime(rows) {
  const batches = [];
  for (let i = 0; i < rows.length; i += TREND_BATCH_SIZE) {
    batches.push(countSentiments(rows.slice(i, i + TREND_BATCH_SIZE).map((row) => row.predicted_sentiment)));
  }
  return {
    type: 'line',
    labels: batches.map((_, i) => `Batch ${i + 1}`),
    datasets: LABELS.map((label, i) => ({
      label, data: batches.map((counts) => counts[i]), borderColor: COLORS[i], backgroundColor: FILLS[i], tension: 0.4
    }))
  };
}

function trainingVsPrediction(rows) {
  const flagged = rows.filter((row) => row.is_training_sample);
  // Metode InSet melabeli semua baris tanpa menandai is_training_sample,
  // jadi label InSet itulah data latihnya dan semua baris punya prediksi.
  const trainingLabels = flagged.length
    ? flagged.map((row) => row.predicted_sentiment)
    : rows.map((row) => row.sentiment_label);
  const predictions = rows.filter((row) => !row.is_training_sample).map((row) => row.predicted_sentiment);

  return barChart(LABELS, [
    { label: 'Training Data', data: countSentiments(trainingLabels), color: '#cbdceb', border: '#7fa3c4' },
    { label: 'Predictions', data: countSentiments(predictions), color: '#1f5182' }
  ]);
}

// ── Pola lanjutan ───────────────────────────────────────────────────────────

/** Berapa kali sentimen yang sama muncul berturut-turut sebanyak n baris, misalnya `Positive_3`. */
function consecutiveSentiments(labels) {
  const runs = [];
  let start = 0;
  for (let i = 1; i < labels.length; i++) {
    if (labels[i] === labels[start]) continue;
    if (labels[start] && i - start > 1) runs.push(`${labels[start]}_${i - start}`);
    start = i;
  }
  return tally(runs);
}

const sentimentTransitions = (labels) => tally(
  labels.slice(1).flatMap((to, i) => (labels[i] && to ? [`${labels[i]}_to_${to}`] : []))
);

function confidenceBySentiment(rows) {
  return Object.fromEntries(SENTIMENTS.map((sentiment) => {
    const scores = confidences(rows.filter((row) => row.predicted_sentiment?.toLowerCase() === sentiment));
    return [sentiment, scores.length ? { count: scores.length, ...summarize(scores) } : []];
  }));
}

function textComplexity(rows) {
  let words = 0;
  let characters = 0;
  let sentences = 0;
  const vocabulary = new Set();
  for (const { clean_text: text } of rows) {
    const tokens = (text || '').match(/\b\w+\b/g) || [];
    words += tokens.length;
    characters += sum(tokens.map((token) => token.length));
    sentences += (text || '').split(/[.!?]+/).filter((part) => part.trim()).length;
    for (const token of tokens) vocabulary.add(token.toLowerCase());
  }
  return {
    avg_word_length: words && characters / words,
    avg_sentence_length: words && words / Math.max(sentences, 1),
    vocabulary_richness: words && vocabulary.size / words
  };
}

function predictionQuality(rows) {
  const scores = confidences(rows);
  if (!scores.length) return NO_CONFIDENCE;
  const high = scores.filter((score) => score > 0.8).length;
  const low = scores.filter((score) => score <= 0.6).length;
  const medium = scores.length - high - low;
  const percent = (count) => (count / scores.length) * 100;
  return {
    high_confidence_predictions: high,
    medium_confidence_predictions: medium,
    low_confidence_predictions: low,
    confidence_distribution: { high: percent(high), medium: percent(medium), low: percent(low) }
  };
}

/** @param {{positive: number, negative: number, neutral: number}} distribution jumlah per sentimen dari hasil analisis */
function analyzeStatistics(rows, distribution) {
  const predicted = rows.map((row) => row.predicted_sentiment);
  return {
    statistics: {
      total_items: rows.length,
      sentiment_distribution: distribution,
      accuracy_metrics: accuracyMetrics(rows),
      confidence_stats: confidenceStats(rows),
      text_length_stats: summarize(lengths(rows))
    },
    charts: {
      sentiment_pie: sentimentPie(distribution),
      confidence_histogram: confidenceHistogram(rows),
      text_length_distribution: textLengthDistribution(rows),
      sentiment_over_time: sentimentOverTime(rows),
      training_vs_prediction: trainingVsPrediction(rows)
    },
    advanced_insights: {
      sentiment_patterns: {
        consecutive_sentiments: consecutiveSentiments(predicted),
        sentiment_transitions: sentimentTransitions(predicted),
        confidence_by_sentiment: confidenceBySentiment(rows)
      },
      text_complexity: textComplexity(rows),
      prediction_quality: predictionQuality(rows)
    }
  };
}

module.exports = { analyzeStatistics };
