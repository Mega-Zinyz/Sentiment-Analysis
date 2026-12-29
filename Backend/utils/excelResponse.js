const XLSX = require('xlsx');

/** Kirim array objek sebagai unduhan .xlsx. */
function sendExcel(res, rows, { sheetName, filename, columnWidths }) {
  const sheet = XLSX.utils.json_to_sheet(rows);
  if (columnWidths) sheet['!cols'] = columnWidths.map((wch) => ({ wch }));

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, sheetName);

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
}

const toIso = (value) => (value ? new Date(value).toISOString() : '');

/** Kolom ekspor untuk baris crawler_tweets. */
const crawlerTweetToRow = (tweet, index) => ({
  No: index + 1,
  tweet_id: tweet.tweet_id || '',
  text: tweet.text || '',
  username: tweet.username || '',
  created_at: toIso(tweet.created_at_tweet),
  url: tweet.url || '',
  likes: tweet.likes || 0,
  retweets: tweet.retweets || 0,
  replies: tweet.replies || 0,
  sentiment_label: tweet.sentiment_label || '',
  manual_label: tweet.manual_label || '',
  notes: tweet.notes || '',
  imported_at: toIso(tweet.imported_at)
});

module.exports = { sendExcel, crawlerTweetToRow, toIso };
