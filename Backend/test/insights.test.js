const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzeStatistics } = require('../utils/insightStats');
const { extractWords, analyzeWords } = require('../utils/insightWords');

const row = (sentiment, confidence, text = 'program bagus') => ({
  clean_text: text, predicted_sentiment: sentiment, prediction_confidence: confidence,
  is_training_sample: 0, sentiment_label: sentiment.toLowerCase()
});
const none = { positive: 0, negative: 0, neutral: 0 };

test('confidence averages are numeric even though MySQL returns DECIMAL as text', () => {
  const { statistics, advanced_insights: advanced } = analyzeStatistics([row('Positive', '0.9000'), row('Positive', '0.5000')], none);
  assert.equal(statistics.confidence_stats.mean, 0.7);
  assert.equal(advanced.sentiment_patterns.confidence_by_sentiment.positive.mean, 0.7);
  assert.equal(advanced.prediction_quality.high_confidence_predictions, 1);
});

test('InSet sessions count their labels as training data', () => {
  const { charts } = analyzeStatistics([row('Positive', '0.9'), row('Negative', '0.9')], none);
  assert.deepEqual(charts.training_vs_prediction.datasets.map((set) => set.data), [[1, 1, 0], [1, 1, 0]]);
});

test('runs and transitions follow the data order', () => {
  const rows = ['Positive', 'Positive', 'Negative', 'Positive'].map((sentiment) => row(sentiment, '0.9'));
  const patterns = analyzeStatistics(rows, none).advanced_insights.sentiment_patterns;
  assert.deepEqual(patterns.consecutive_sentiments, { Positive_2: 1 });
  assert.deepEqual(patterns.sentiment_transitions, { Positive_to_Positive: 1, Positive_to_Negative: 1, Negative_to_Positive: 1 });
});

test('an empty session produces zeros, not NaN', () => {
  const result = JSON.stringify([analyzeStatistics([], none), analyzeWords([])]);
  assert.doesNotMatch(result, /null/);
});

test('words exclude links, mentions, and function words', () => {
  assert.deepEqual(extractWords('Yang @budi bilang #Jalan rusak https://t.co/x'), ['bilang', 'jalan', 'rusak']);
  assert.deepEqual(analyzeWords([row('Positive', '1', 'jalan rusak'), row('Negative', '1', 'jalan')]).word_counts[0], { word: 'jalan', count: 2 });
});
