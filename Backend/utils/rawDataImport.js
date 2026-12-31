/** Ubah unggahan (teks tempel, CSV, Excel) menjadi baris siap simpan. Tidak menyentuh database. */
const csv = require('csv-parser');
const fs = require('fs');
const XLSX = require('xlsx');
const { parseRawTwitterData } = require('./rawDataProcessor');
const { stripUrls, normalizeTweet } = require('./rawTweets');

/** @typedef {{rawData: string, timestamp: string|Date|null, username: string, cleanText: string}} ImportedItem */

/** Satu baris teks tempel, atau null bila tidak layak dipakai. */
function parseTextLine(rawData) {
  if (typeof rawData !== 'string' || rawData.trim().length < 10) return null;
  const { success, timestamp, username, message } = parseRawTwitterData(rawData);
  if (!success) return null;
  const cleanText = stripUrls(message);
  return cleanText.length < 3 ? null : { rawData, timestamp, username: username || 'unknown', cleanText };
}

/** Isi satu baris CSV: teks biasa, atau `waktu<TAB>username<TAB>teks`. */
function parseCsvText(rawText) {
  const parts = rawText.split('\t').map((part) => part.trim());
  const [timestamp, username, rawData] = parts.length >= 3 ? parts : [null, null, rawText];
  const cleanText = stripUrls(rawData);
  return cleanText.length <= 5
    ? null
    : { rawData, timestamp: timestamp || null, username: username || 'unknown', cleanText };
}

/** Teks tweet dari satu baris CSV; kolom pertama dipakai bila nama kolomnya tidak dikenal. */
const csvRowText = (row) => (
  row.text || row.tweet || row.content || row.message ||
  row.Text || row.Tweet || row.Content || row.Message ||
  Object.values(row)[0] || ''
).trim();

async function readCsvTexts(filePath) {
  const texts = [];
  const input = fs.createReadStream(filePath);
  const rows = input.pipe(csv());
  input.on('error', (error) => rows.destroy(error));
  for await (const row of rows) {
    const text = csvRowText(row);
    if (text) texts.push(text);
  }
  return texts;
}

const findColumn = (keys, names) => {
  for (const name of names) {
    const key = keys.find((k) => k.toLowerCase() === name);
    if (key) return key;
  }
  return null;
};

function readExcelRows(filePath) {
  const workbook = XLSX.readFile(filePath);
  return XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { defval: '' });
}

/** Buat pembaca baris Excel sesuai nama kolom yang tersedia. */
function createExcelRowParser(firstRow) {
  const keys = Object.keys(firstRow);
  const textColumn = findColumn(keys, ['text', 'tweet', 'content', 'message', 'kalimat']) || keys[0];
  const usernameColumn = findColumn(keys, ['username', 'user']);
  const dateColumn = findColumn(keys, ['created_at', 'date', 'tanggal']);

  return (row) => {
    const rawData = String(row[textColumn] || '').trim();
    const cleanText = normalizeTweet(rawData);
    if (cleanText.length < 3) return null;
    const date = dateColumn && row[dateColumn] ? new Date(row[dateColumn]) : null;
    return {
      rawData,
      timestamp: date && !Number.isNaN(date.getTime()) ? date : null,
      username: (usernameColumn && String(row[usernameColumn] || '')) || 'unknown',
      cleanText
    };
  };
}

/**
 * Jalankan `parse` pada semua baris, dengan jeda berkala supaya server tetap melayani request lain.
 * @returns {Promise<{items: ImportedItem[], invalid: number}>}
 */
async function parseRows(rows, parse, batchSize = 5000) {
  const items = [];
  for (let i = 0; i < rows.length; i++) {
    const item = parse(rows[i]);
    if (item) items.push(item);
    if ((i + 1) % batchSize === 0) await new Promise((resolve) => setImmediate(resolve));
  }
  return { items, invalid: rows.length - items.length };
}

module.exports = { parseTextLine, parseCsvText, readCsvTexts, readExcelRows, createExcelRowParser, parseRows };
