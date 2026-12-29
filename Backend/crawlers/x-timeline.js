/** Mengubah data halaman pencarian X menjadi tweet dengan bentuk yang seragam. */

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>' };
const decode = (text) => text.replace(/&(amp|lt|gt);/g, (entity) => ENTITIES[entity]);

function toTweet(result) {
  const tweet = result?.tweet || result; // dibungkus lagi bila visibilitasnya dibatasi
  const legacy = tweet?.legacy;
  const id = tweet?.rest_id || legacy?.id_str;
  // Tweet panjang menyimpan teks utuhnya di note_tweet; full_text terpotong.
  const text = tweet?.note_tweet?.note_tweet_results?.result?.text || legacy?.full_text;
  if (!id || !text) return null;

  const user = tweet.core?.user_results?.result;
  const username = user?.core?.screen_name || user?.legacy?.screen_name || 'unknown';
  const createdAt = new Date(legacy.created_at);
  return {
    id,
    text: decode(text).trim(),
    username,
    authorId: legacy.user_id_str || user?.rest_id || null,
    created_at: isNaN(createdAt) ? null : createdAt.toISOString(),
    url: `https://x.com/${username}/status/${id}`,
    likes: legacy.favorite_count || 0,
    retweets: legacy.retweet_count || 0,
    replies: legacy.reply_count || 0
  };
}

/** Tweet dari respons SearchTimeline. Iklan serta tweet yang hanya dikutip tidak diambil. */
function parseSearchTimeline(json) {
  const instructions = json?.data?.search_by_raw_query?.search_timeline?.timeline?.instructions || [];
  return instructions
    .flatMap((instruction) => instruction.entries || (instruction.entry ? [instruction.entry] : []))
    .flatMap(({ content }) => [content?.itemContent, ...(content?.items || []).map((i) => i.item?.itemContent)])
    .filter((item) => item?.tweet_results && !item.promotedMetadata)
    .map((item) => toTweet(item.tweet_results.result))
    .filter(Boolean);
}

/** Dijalankan di dalam browser, jadi tidak boleh memakai apa pun dari luar fungsi ini. */
function extractTweetsFromDom(articles) {
  return articles.map((article) => {
    const text = article.querySelector('[data-testid="tweetText"]')?.innerText.trim();
    // Tautan pada waktu tayang selalu milik tweet itu sendiri, bukan tweet yang dikutip.
    const time = article.querySelector('a[href*="/status/"] time');
    const url = (time?.closest('a') || article.querySelector('a[href*="/status/"]'))?.href;
    const [, username, id] = url?.match(/\/([^/]+)\/status\/(\d+)/) || [];
    if (!text || !id) return null;

    const count = (name) => {
      const label = article.querySelector(`[data-testid="${name}"]`)?.getAttribute('aria-label');
      return Number((label || '').replace(/[.,]/g, '').match(/\d+/)?.[0] || 0);
    };
    return {
      id,
      text,
      username,
      authorId: null,
      created_at: time?.getAttribute('datetime') || null,
      url,
      likes: count('like'),
      retweets: count('retweet'),
      replies: count('reply')
    };
  }).filter(Boolean);
}

module.exports = { parseSearchTimeline, extractTweetsFromDom };
