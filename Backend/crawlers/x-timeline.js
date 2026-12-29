/** Mengubah data halaman pencarian X menjadi tweet dengan bentuk yang seragam. */

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>' };
const decode = (text) => text.replace(/&(amp|lt|gt);/g, (entity) => ENTITIES[entity]);

function toTweet(result) {
  const tweet = result?.tweet || result; // dibungkus lagi bila visibilitasnya dibatasi
  const legacy = tweet?.legacy || {};
  // Sejak akhir 2026 X memindahkan isi legacy ke details dan counts. Keduanya didukung.
  const { details = {}, counts = legacy } = tweet || {};
  const id = tweet?.rest_id || legacy.id_str;
  // Tweet panjang menyimpan teks utuhnya di note_tweet; full_text terpotong.
  const text = tweet?.note_tweet?.note_tweet_results?.result?.text
    || details.full_text || legacy.full_text;
  if (!id || !text) return null;

  const user = tweet.core?.user_results?.result;
  const username = user?.core?.screen_name || user?.legacy?.screen_name || 'unknown';
  const createdAt = new Date(details.created_at_ms || legacy.created_at);
  return {
    id,
    text: decode(text).trim(),
    username,
    authorId: legacy.user_id_str || user?.rest_id || null,
    created_at: isNaN(createdAt) ? null : createdAt.toISOString(),
    url: `https://x.com/${username}/status/${id}`,
    likes: counts.favorite_count || 0,
    retweets: counts.retweet_count || 0,
    replies: counts.reply_count || 0
  };
}

/**
 * Tweet dari respons pencarian. Iklan serta tweet yang hanya dikutip tidak diambil.
 * @returns {Array|null} array kosong berarti X menjawab "tidak ada hasil"; null berarti ini bukan hasil pencarian
 */
function parseSearchTimeline(json) {
  const instructions = json?.data?.search_by_raw_query?.search_timeline?.timeline?.instructions;
  if (!Array.isArray(instructions)) return null;
  return instructions
    .flatMap((instruction) => instruction.entries || (instruction.entry ? [instruction.entry] : []))
    .flatMap(({ content }) => [content?.itemContent, ...(content?.items || []).map((i) => i.item?.itemContent)])
    .filter((item) => item?.tweet_results && !item.promotedMetadata)
    .map((item) => toTweet(item.tweet_results.result))
    .filter(Boolean);
}

/** Hasil pertama tidak diminta lewat API, tetapi sudah ditanam X di dalam HTML halaman pencarian. */
function parseSearchPage(html) {
  const scripts = html.matchAll(/<script\b[^>]*data-graphql-request-stream[^>]*>([\s\S]*?)<\/script>/g);
  const results = [...scripts]
    .flatMap(([, json]) => JSON.parse(json))
    .map((entry) => parseSearchTimeline(entry.result?.value))
    .filter(Boolean);
  return results.length ? results.flat() : null;
}

/** Dijalankan di dalam browser, jadi tidak boleh memakai apa pun dari luar fungsi ini. */
function extractTweetsFromDom(articles) {
  return articles.map((article) => {
    const text = article.querySelector('[data-testid="tweetText"], [id$="-text"]')?.innerText.trim();
    // Tautan pada waktu tayang selalu milik tweet itu sendiri, bukan tweet yang dikutip.
    const time = article.querySelector('a[href*="/status/"] time');
    const url = (time?.closest('a') || article.querySelector('a[id$="-time"]') || article.querySelector('a[href*="/status/"]'))?.href;
    const [, username, id] = url?.match(/\/([^/]+)\/status\/(\d+)/) || [];
    if (!text || !id) return null;

    // Tanpa penanda waktu, waktu tayang dihitung dari ID tweet (milidetik ada di bit ke-22 ke atas).
    const createdAt = time?.getAttribute('datetime')
      || new Date(Number(BigInt(id) >> 22n) + 1288834974657).toISOString();
    const count = (name) => {
      const label = article.querySelector(`[data-testid="${name}"], [data-engagement-action="${name}"] [aria-label]`)?.getAttribute('aria-label');
      return Number((label || '').replace(/[.,]/g, '').match(/\d+/)?.[0] || 0);
    };
    return {
      id,
      text,
      username,
      authorId: null,
      created_at: createdAt,
      url,
      likes: count('like'),
      retweets: count('retweet'),
      replies: count('reply')
    };
  }).filter(Boolean);
}

module.exports = { parseSearchTimeline, parseSearchPage, extractTweetsFromDom };
