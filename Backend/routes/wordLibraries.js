const express = require('express');
const router = express.Router();
const { getDb } = require('../config/mysql-database');
const { runBatchAnalysis } = require('../utils/pythonRunner');

const MIN_SAMPLES_PER_CLASS = 5; // minimum per class to do evaluation

// Get all word libraries for current user
router.get('/', async (req, res) => {
  try {
    const db = getDb();
    const userId = req.user.userId;
    
    const [libraries] = await db.execute(`
      SELECT 
        wl.*,
        COUNT(DISTINCT wlw.id) as word_count,
        COUNT(DISTINCT wls.id) as sample_count
      FROM word_libraries wl
      LEFT JOIN word_library_words wlw ON wl.id = wlw.library_id
      LEFT JOIN word_library_samples wls ON wl.id = wls.library_id
      WHERE wl.user_id = ? AND wl.is_system = FALSE
      GROUP BY wl.id
      ORDER BY wl.is_default DESC, wl.created_at DESC
    `, [userId]);
    
    res.json({ success: true, libraries });
  } catch (error) {
    console.error('Error fetching word libraries:', error);
    res.status(500).json({ error: 'Failed to fetch word libraries' });
  }
});

// Get specific library with words and samples
router.get('/:id', async (req, res) => {
  try {
    const db = getDb();
    const userId = req.user.userId;
    const libraryId = req.params.id;
    
    // Get library details
    const [libraries] = await db.execute(`
      SELECT * FROM word_libraries 
      WHERE id = ? AND user_id = ?
    `, [libraryId, userId]);
    
    if (libraries.length === 0) {
      return res.status(404).json({ error: 'Library not found' });
    }
    
    // Get words grouped by sentiment
    const [words] = await db.execute(`
      SELECT word, sentiment, weight
      FROM word_library_words
      WHERE library_id = ?
      ORDER BY sentiment, word
    `, [libraryId]);
    
    // Get sample tweets grouped by sentiment
    const [samples] = await db.execute(`
      SELECT id, tweet_text, sentiment, created_at
      FROM word_library_samples
      WHERE library_id = ?
      ORDER BY sentiment, created_at DESC
    `, [libraryId]);
    
    // Group words by sentiment
    const wordsBySentiment = {
      positive: words.filter(w => w.sentiment === 'positive'),
      negative: words.filter(w => w.sentiment === 'negative'),
      neutral: words.filter(w => w.sentiment === 'neutral')
    };
    
    // Group samples by sentiment
    const samplesBySentiment = {
      positive: samples.filter(s => s.sentiment === 'positive'),
      negative: samples.filter(s => s.sentiment === 'negative'),
      neutral: samples.filter(s => s.sentiment === 'neutral')
    };
    
    res.json({
      success: true,
      library: libraries[0],
      words: wordsBySentiment,
      samples: samplesBySentiment
    });
  } catch (error) {
    console.error('Error fetching library details:', error);
    res.status(500).json({ error: 'Failed to fetch library details' });
  }
});

// Compute evaluation metrics from library samples
// POST /word-libraries/:id/compute-metrics
router.post('/:id/compute-metrics', async (req, res) => {
  const db = getDb();
  const userId = req.user.userId;
  const libraryId = req.params.id;

  try {
    // Verify ownership
    const [libs] = await db.execute(
      'SELECT id FROM word_libraries WHERE id = ? AND user_id = ?',
      [libraryId, userId]
    );
    if (libs.length === 0) return res.status(404).json({ error: 'Library not found' });

    // Fetch all labeled samples
    const [samples] = await db.execute(
      'SELECT tweet_text, sentiment FROM word_library_samples WHERE library_id = ? ORDER BY sentiment',
      [libraryId]
    );

    // Count per class
    const counts = { positive: 0, negative: 0, neutral: 0 };
    for (const s of samples) counts[s.sentiment] = (counts[s.sentiment] || 0) + 1;

    if (counts.positive < MIN_SAMPLES_PER_CLASS || counts.negative < MIN_SAMPLES_PER_CLASS || counts.neutral < MIN_SAMPLES_PER_CLASS) {
      return res.json({
        success: true,
        metrics: null,
        reason: `Butuh minimal ${MIN_SAMPLES_PER_CLASS} sampel per kelas. Saat ini: Positive=${counts.positive}, Negative=${counts.negative}, Neutral=${counts.neutral}`
      });
    }

    // Format training data for Python
    const trainingData = samples.map(s => ({
      text: s.tweet_text,
      label: s.sentiment.charAt(0).toUpperCase() + s.sentiment.slice(1)
    }));

    const testSplit = 0.2;
    const { testMetrics, trainingMetrics } = await runBatchAnalysis(trainingData, { testSplit });

    let metrics = null;
    if (testMetrics) {
      metrics = { ...testMetrics, source: 'test_set', testSplit };
    } else if (trainingMetrics) {
      metrics = { ...trainingMetrics, source: 'training_set' };
    }

    res.json({ success: true, metrics, total_samples: samples.length, distribution: counts });

  } catch (error) {
    console.error('Error in compute-metrics:', error);
    res.status(500).json({ error: 'Failed to compute metrics', details: error.message });
  }
});

// Create new word library
router.post('/', async (req, res) => {
  try {
    const db = getDb();
    const userId = req.user.userId;
    const { name, description } = req.body;
    
    if (!name) {
      return res.status(400).json({ error: 'Library name is required' });
    }
    
    const [result] = await db.execute(`
      INSERT INTO word_libraries (user_id, name, description)
      VALUES (?, ?, ?)
    `, [userId, name, description || '']);
    
    res.json({ success: true, libraryId: result.insertId });
  } catch (error) {
    console.error('Error creating library:', error);
    res.status(500).json({ error: 'Failed to create library' });
  }
});

// Add words to library
router.post('/:id/words', async (req, res) => {
  try {
    const db = getDb();
    const userId = req.user.userId;
    const libraryId = req.params.id;
    const { words, sentiment } = req.body;
    
    if (!words || !Array.isArray(words) || !sentiment) {
      return res.status(400).json({ error: 'Words array and sentiment are required' });
    }
    
    // Verify ownership
    const [libraries] = await db.execute(`
      SELECT id FROM word_libraries WHERE id = ? AND user_id = ?
    `, [libraryId, userId]);
    
    if (libraries.length === 0) {
      return res.status(404).json({ error: 'Library not found' });
    }
    
    let addedCount = 0;
    for (const word of words) {
      if (word.trim()) {
        try {
          await db.execute(`
            INSERT INTO word_library_words (library_id, word, sentiment)
            VALUES (?, ?, ?)
            ON DUPLICATE KEY UPDATE sentiment = VALUES(sentiment)
          `, [libraryId, word.trim().toLowerCase(), sentiment]);
          addedCount++;
        } catch (err) {
          // Skip duplicates
        }
      }
    }
    
    res.json({ success: true, added: addedCount });
  } catch (error) {
    console.error('Error adding words:', error);
    res.status(500).json({ error: 'Failed to add words' });
  }
});

// Add sample tweet to library
router.post('/:id/samples', async (req, res) => {
  try {
    const db = getDb();
    const userId = req.user.userId;
    const libraryId = req.params.id;
    const { tweetText, sentiment } = req.body;
    
    if (!tweetText || !sentiment) {
      return res.status(400).json({ error: 'Tweet text and sentiment are required' });
    }
    
    // Verify ownership
    const [libraries] = await db.execute(`
      SELECT id FROM word_libraries WHERE id = ? AND user_id = ?
    `, [libraryId, userId]);
    
    if (libraries.length === 0) {
      return res.status(404).json({ error: 'Library not found' });
    }
    
    const [result] = await db.execute(`
      INSERT INTO word_library_samples (library_id, user_id, tweet_text, sentiment)
      VALUES (?, ?, ?, ?)
    `, [libraryId, userId, tweetText, sentiment]);
    
    res.json({ success: true, sampleId: result.insertId });
  } catch (error) {
    console.error('Error adding sample:', error);
    res.status(500).json({ error: 'Failed to add sample tweet' });
  }
});

// Delete word from library
router.delete('/:id/words/:word', async (req, res) => {
  try {
    const db = getDb();
    const userId = req.user.userId;
    const libraryId = req.params.id;
    const word = req.params.word;
    
    // Verify ownership
    const [libraries] = await db.execute(`
      SELECT id FROM word_libraries WHERE id = ? AND user_id = ?
    `, [libraryId, userId]);
    
    if (libraries.length === 0) {
      return res.status(404).json({ error: 'Library not found' });
    }
    
    await db.execute(`
      DELETE FROM word_library_words
      WHERE library_id = ? AND word = ?
    `, [libraryId, word]);
    
    res.json({ success: true, message: 'Word deleted successfully' });
  } catch (error) {
    console.error('Error deleting word:', error);
    res.status(500).json({ error: 'Failed to delete word' });
  }
});

// Delete sample from library
router.delete('/:id/samples/:sampleId', async (req, res) => {
  try {
    const db = getDb();
    const userId = req.user.userId;
    const libraryId = req.params.id;
    const sampleId = req.params.sampleId;
    
    // Verify ownership
    const [libraries] = await db.execute(`
      SELECT id FROM word_libraries WHERE id = ? AND user_id = ?
    `, [libraryId, userId]);
    
    if (libraries.length === 0) {
      return res.status(404).json({ error: 'Library not found' });
    }
    
    await db.execute(`
      DELETE FROM word_library_samples
      WHERE id = ? AND library_id = ?
    `, [sampleId, libraryId]);
    
    res.json({ success: true, message: 'Sample deleted successfully' });
  } catch (error) {
    console.error('Error deleting sample:', error);
    res.status(500).json({ error: 'Failed to delete sample' });
  }
});

// Delete entire library
router.delete('/:id', async (req, res) => {
  try {
    const db = getDb();
    const userId = req.user.userId;
    const libraryId = req.params.id;
    
    // Check if default library
    const [libraries] = await db.execute(`
      SELECT is_default FROM word_libraries WHERE id = ? AND user_id = ?
    `, [libraryId, userId]);
    
    if (libraries.length === 0) {
      return res.status(404).json({ error: 'Library not found' });
    }
    
    if (libraries[0].is_default) {
      return res.status(400).json({ error: 'Cannot delete default library' });
    }
    
    await db.execute(`DELETE FROM word_libraries WHERE id = ? AND user_id = ?`, [libraryId, userId]);
    
    res.json({ success: true, message: 'Library deleted successfully' });
  } catch (error) {
    console.error('Error deleting library:', error);
    res.status(500).json({ error: 'Failed to delete library' });
  }
});

const IMPORT_CHUNK_SIZE = 500;

/** INSERT banyak baris sekaligus. Mengembalikan jumlah baris yang benar-benar tersimpan. */
async function bulkInsert(db, sql, rows) {
  let inserted = 0;
  for (let i = 0; i < rows.length; i += IMPORT_CHUNK_SIZE) {
    const [result] = await db.query(sql, [rows.slice(i, i + IMPORT_CHUNK_SIZE)]);
    inserted += result.affectedRows;
  }
  return inserted;
}

/** Salin tweet dari sesi milik pengguna ke kamus, sebagai sampel sekaligus daftar kata. */
const importTweetsHandler = ({ labeledOnly }) => async (req, res) => {
  try {
    const db = getDb();
    const { userId } = req.user;
    const libraryId = req.params.id;
    const { sessionId } = req.body;

    if (!sessionId) {
      return res.status(400).json({ error: 'Session ID is required' });
    }

    const [libraries] = await db.execute(
      'SELECT id FROM word_libraries WHERE id = ? AND user_id = ?', [libraryId, userId]
    );
    if (libraries.length === 0) {
      return res.status(404).json({ error: 'Library not found' });
    }

    const [tweets] = await db.execute(
      `SELECT clean_text, sentiment_label FROM raw_twitter_data
       WHERE user_id = ? AND session_id = ? ${labeledOnly ? 'AND sentiment_label IS NOT NULL' : ''}
       ORDER BY id`,
      [userId, sessionId]
    );
    if (tweets.length === 0) {
      return res.status(400).json({
        error: labeledOnly ? 'No labeled tweets found in this session' : 'No tweets found in this session'
      });
    }

    const samples = [];
    const words = new Map(); // satu kata hanya punya satu sentimen per kamus: yang pertama ditemukan
    for (const { clean_text, sentiment_label } of tweets) {
      const sentiment = (sentiment_label || 'neutral').toLowerCase();
      samples.push([libraryId, userId, clean_text, sentiment]);
      clean_text.toLowerCase().replace(/[^\w\s]/g, ' ').split(/\s+/)
        .filter((word) => word.length > 2 && word.length <= 255 && !words.has(word))
        .forEach((word) => words.set(word, sentiment));
    }

    const samplesAdded = await bulkInsert(
      db, 'INSERT INTO word_library_samples (library_id, user_id, tweet_text, sentiment) VALUES ?', samples
    );
    const wordsAdded = await bulkInsert(
      db, 'INSERT IGNORE INTO word_library_words (library_id, word, sentiment) VALUES ?',
      [...words].map(([word, sentiment]) => [libraryId, word, sentiment])
    );

    res.json({
      success: true,
      message: 'Tweets imported successfully',
      samplesAdded,
      wordsAdded,
      totalWords: words.size
    });
  } catch (error) {
    console.error('Error importing tweets to library:', error);
    res.status(500).json({ error: 'Failed to import tweets' });
  }
};

router.post('/:id/import-labeled-tweets', importTweetsHandler({ labeledOnly: true }));
// Tweet tanpa label dianggap netral.
router.post('/:id/import-all-tweets', importTweetsHandler({ labeledOnly: false }));

module.exports = router;
