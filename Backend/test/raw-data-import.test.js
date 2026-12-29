const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  parseTextLine, parseCsvText, readCsvTexts, createExcelRowParser, parseRows
} = require('../utils/rawDataImport');

test('a pasted line keeps its columns and loses its links', () => {
  const item = parseTextLine('2022-03-31 14:32:04+00:00 budi Pelayanan bagus sekali https://t.co/x 1');
  assert.equal(item.username, 'budi');
  assert.equal(item.cleanText, 'Pelayanan bagus sekali');
  assert.equal(parseTextLine('pendek'), null);
  assert.equal(parseTextLine({ text: 'bukan string' }), null);
});

test('a CSV cell may hold plain text or tab-separated columns', () => {
  assert.deepEqual(parseCsvText('2024-01-02\tani\tJalan rusak parah'), {
    rawData: 'Jalan rusak parah', timestamp: '2024-01-02', username: 'ani', cleanText: 'Jalan rusak parah'
  });
  assert.equal(parseCsvText('Jalan rusak parah').username, 'unknown');
  assert.equal(parseCsvText('ok'), null);
});

test('CSV files are read from the text column', async () => {
  const file = path.join(os.tmpdir(), `impor-${process.pid}.csv`);
  fs.writeFileSync(file, 'id,text\n1,"Halo, dunia"\n2,\n3,Selamat pagi\n');
  try {
    assert.deepEqual(await readCsvTexts(file), ['Halo, dunia', '2', 'Selamat pagi']);
    await assert.rejects(readCsvTexts(`${file}.tidak-ada`), { code: 'ENOENT' });
  } finally {
    fs.rmSync(file);
  }
});

test('Excel columns are found by name, whatever their case or order', async () => {
  const rows = [
    { Tanggal: '2024-05-01', User: 'ani', Kalimat: 'Program ini bagus' },
    { Tanggal: 'bukan tanggal', User: '', Kalimat: 'Program ini buruk' },
    { Tanggal: '', User: 'cici', Kalimat: '' }
  ];
  const { items, invalid } = await parseRows(rows, createExcelRowParser(rows[0]));
  assert.equal(invalid, 1);
  assert.deepEqual(items.map((item) => item.username), ['ani', 'unknown']);
  assert.ok(items[0].timestamp instanceof Date);
  assert.equal(items[1].timestamp, null);
});
