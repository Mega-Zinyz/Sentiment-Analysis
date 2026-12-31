/** Impor data mentah: teks tempel, CSV, dan Excel. */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { getDb } = require('../config/mysql-database');
const { insertRawTweets } = require('../utils/rawTweets');
const { routeHandler } = require('../utils/routeHandler');
const {
  parseTextLine, parseCsvText, readCsvTexts, readExcelRows, createExcelRowParser, parseRows
} = require('../utils/rawDataImport');

const UPLOAD_DIR = path.join(__dirname, '../temp/uploads');
const MAX_FILE_SIZE = 50 * 1024 * 1024;
const MIN_ROWS = 20;
const MIN_VALID = 15;
const MAX_ROWS = 100000;

function createFileUpload(extensions, mimeTypes, errorMessage) {
  return multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => {
        fs.mkdirSync(UPLOAD_DIR, { recursive: true });
        cb(null, UPLOAD_DIR);
      },
      filename: (req, file, cb) => cb(null, `${Date.now()}_${path.basename(file.originalname)}`)
    }),
    limits: { fileSize: MAX_FILE_SIZE },
    fileFilter: (req, file, cb) => {
      const accepted = mimeTypes.includes(file.mimetype) ||
        extensions.includes(path.extname(file.originalname).toLowerCase());
      cb(accepted ? null : new Error(errorMessage), accepted);
    }
  });
}

const upload = createFileUpload(['.csv'], ['text/csv'], 'Only CSV files are allowed');
const uploadExcel = createFileUpload(
  ['.xlsx', '.xls'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel'],
  'Only Excel files (.xlsx, .xls) are allowed'
);

const removeFile = (filePath) => fs.promises.rm(filePath, { force: true })
  .catch((error) => console.error(`Berkas unggahan gagal dihapus: ${error.message}`));

// ── Status sesi ─────────────────────────────────────────────────────────────

/** Bagian acak mencegah bentrok saat dua pengguna mengunggah nama yang sama bersamaan. */
const createSessionId = (name) =>
  `${(name || 'session').slice(0, 70)}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

async function createSession(userId, name, totalItems = 0) {
  const sessionId = createSessionId(name);
  await getDb().execute(
    `INSERT INTO data_sessions (user_id, session_id, session_name, status, total_items, started_at)
     VALUES (?, ?, ?, 'uploading', ?, NOW())`,
    [userId, sessionId, name || sessionId, totalItems]
  );
  return sessionId;
}

const failSession = (userId, sessionId, error) => getDb().execute(
  "UPDATE data_sessions SET status = 'failed', error_message = ? WHERE session_id = ? AND user_id = ?",
  [error.message, sessionId, userId]
);

/** Simpan semua baris lalu tandai sesi siap dipakai. Bila gagal, sesi ditandai gagal. */
async function saveItems(userId, sessionId, items, invalid) {
  const db = getDb();
  try {
    const saved = await insertRawTweets(db, items.map((item) => [
      userId, sessionId, item.rawData, item.timestamp, item.username, item.cleanText
    ]));
    await db.execute(
      `UPDATE data_sessions
       SET status = 'uploaded', processed_items = ?, valid_items = ?, invalid_items = ?, completed_at = NOW()
       WHERE session_id = ? AND user_id = ?`,
      [saved, saved, invalid, sessionId, userId]
    );
    return saved;
  } catch (error) {
    await failSession(userId, sessionId, error);
    throw error;
  }
}

// ── Teks tempel ─────────────────────────────────────────────────────────────

/** POST /api/raw-data/upload */
const uploadRawDataHandler = routeHandler('Failed to process raw data', async (req, res) => {
  const { userId } = req.user;
  const { rawDataArray, sessionName } = req.body;

  const invalidInput =
    !Array.isArray(rawDataArray) ? 'rawDataArray is required and must be an array of strings' :
    !rawDataArray.length ? 'rawDataArray cannot be empty' :
    rawDataArray.length < MIN_ROWS
      ? 'Need at least 20 data points for meaningful analysis (15 for training + 5 for prediction)' :
    rawDataArray.length > MAX_ROWS
      ? `Dataset too large. Maximum 100,000 data points supported per upload. Received: ${rawDataArray.length}` : null;
  if (invalidInput) return res.status(400).json({ error: invalidInput });

  const { items, invalid } = await parseRows(rawDataArray, parseTextLine);
  if (items.length < MIN_VALID) {
    return res.status(400).json({
      error: items.length
        ? `Only ${items.length} valid items found after cleaning. Need at least 15 for analysis.`
        : 'No valid data found after processing. Please check your data format.',
      debug: {
        inputCount: rawDataArray.length,
        validCount: items.length,
        invalidCount: invalid,
        sampleInput: rawDataArray.slice(0, 5)
      }
    });
  }

  const sessionId = await createSession(userId, sessionName, rawDataArray.length);
  const saved = await saveItems(userId, sessionId, items, invalid);

  res.json({
    success: true,
    message: `Successfully processed ${saved} items using streaming approach`,
    sessionId,
    stats: {
      totalInput: rawDataArray.length,
      validAfterProcessing: saved,
      filtered: invalid,
      sessionId,
      readyForLabeling: true
    },
    sampleData: items.slice(0, 3),
    nextStep: 'Label 15 training samples (5 positive, 5 negative, 5 neutral)'
  });
});

// ── CSV ─────────────────────────────────────────────────────────────────────

/** POST /api/raw-data/upload-csv — dijawab segera, isi berkas diproses di belakang layar. */
const uploadCsvFileHandler = routeHandler('Failed to upload CSV file', async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No CSV file uploaded' });
  const { userId } = req.user;

  let sessionId;
  try {
    sessionId = await createSession(userId, req.body.sessionName || 'CSV Upload');
  } catch (error) {
    await removeFile(req.file.path);
    throw error;
  }

  res.json({ success: true, sessionId, message: 'CSV file uploaded, processing started' });
  processCsv(userId, sessionId, req.file.path)
    .catch((error) => console.error(`❌ [${sessionId}] CSV gagal diproses:`, error));
});

async function processCsv(userId, sessionId, filePath) {
  try {
    const texts = await readCsvTexts(filePath);
    await getDb().execute(
      'UPDATE data_sessions SET total_items = ? WHERE session_id = ? AND user_id = ?', [texts.length, sessionId, userId]
    );
    if (texts.length < MIN_ROWS) throw new Error(`Need at least 20 data points. Found ${texts.length}`);

    const { items, invalid } = await parseRows(texts, parseCsvText);
    const saved = await saveItems(userId, sessionId, items, invalid);
    console.log(`✅ [${sessionId}] CSV: ${saved} valid, ${invalid} invalid`);
  } catch (error) {
    await failSession(userId, sessionId, error);
    throw error;
  } finally {
    await removeFile(filePath);
  }
}

// ── Excel ───────────────────────────────────────────────────────────────────

/** POST /api/raw-data/upload-excel */
const uploadExcelFileHandler = routeHandler('Gagal memproses file Excel', async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No Excel file uploaded' });
  const { userId } = req.user;

  try {
    const rows = readExcelRows(req.file.path);
    if (!rows.length) return res.status(400).json({ error: 'File Excel kosong atau tidak dapat dibaca' });

    const { items, invalid } = await parseRows(rows, createExcelRowParser(rows[0]));
    if (items.length < MIN_VALID) {
      return res.status(400).json({
        error: `Hanya ${items.length} data valid ditemukan. Minimal 15 data diperlukan.`,
        total: rows.length,
        valid: items.length,
        invalid
      });
    }

    const sessionId = await createSession(userId, req.body.sessionName || 'Excel Upload', items.length);
    const saved = await saveItems(userId, sessionId, items, invalid);
    res.json({
      success: true,
      sessionId,
      totalItems: saved,
      invalidItems: invalid,
      message: `${saved} data berhasil diimport dari Excel`
    });
  } finally {
    await removeFile(req.file.path);
  }
});

module.exports = { upload, uploadExcel, uploadRawDataHandler, uploadCsvFileHandler, uploadExcelFileHandler };
