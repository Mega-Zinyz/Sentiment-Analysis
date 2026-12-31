const express = require('express');
const fs = require('fs/promises');
const path = require('path');

const LOG_FILE = path.join(__dirname, '..', 'logs', 'failed_tweets.log');

const router = express.Router();

/** GET /api/debug/failed-tweets?n=50 — `n` baris terakhir dari log (khusus admin). */
router.get('/failed-tweets', async (req, res) => {
  const n = Math.max(1, Math.min(500, parseInt(req.query.n, 10) || 50));
  try {
    const lines = (await fs.readFile(LOG_FILE, 'utf8')).split(/\r?\n/).filter(Boolean);
    res.json({ lines: lines.slice(-n), totalLines: lines.length });
  } catch (error) {
    if (error.code === 'ENOENT') return res.json({ lines: [], message: 'No failed tweets log found' });
    console.error('Error reading failed_tweets.log:', error);
    res.status(500).json({ error: 'Failed to read failed tweets log', details: error.message });
  }
});

/** POST /api/debug/manual-log — catat entri uji ke log yang sama (semua pengguna yang login). */
async function manualLogHandler(req, res) {
  const { userId, username } = req.user;
  const record = {
    when: new Date().toISOString(),
    triggeredBy: { id: userId, username },
    reason: 'manual_test',
    payload: req.body || {}
  };
  try {
    await fs.mkdir(path.dirname(LOG_FILE), { recursive: true });
    await fs.appendFile(LOG_FILE, `${JSON.stringify(record)}\n`);
    res.json({ success: true, recorded: true });
  } catch (error) {
    console.error('Failed to write manual debug log:', error);
    res.status(500).json({ success: false, error: error.message });
  }
}

module.exports = { router, manualLogHandler };
