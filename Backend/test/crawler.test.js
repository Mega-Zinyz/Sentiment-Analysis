const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const PlaywrightCrawler = require('../crawlers/playwright-crawler');
const { parseSearchTimeline } = require('../crawlers/x-timeline');
const { COOKIES, fakeX, makeTweets } = require('./helpers/fake-x');

const { hasValidSession, nextUntil } = PlaywrightCrawler;

test('nextUntil revisits the oldest day once, then moves past it', () => {
  assert.equal(nextUntil('2026-06-10T08:00:00Z', null, null), '2026-06-11');
  assert.equal(nextUntil('2026-06-10T08:00:00Z', '2026-06-11', null), '2026-06-10');
  assert.equal(nextUntil('2026-06-10T08:00:00Z', '2026-06-11', '2026-06-10'), null);
});

test('hasValidSession needs an unexpired auth_token cookie', () => {
  assert.equal(hasValidSession(null), false);
  assert.equal(hasValidSession([{ name: 'lang', value: 'id' }]), false);
  assert.equal(hasValidSession([{ name: 'auth_token', value: 'x', expirationDate: 1000 }]), false);
  assert.equal(hasValidSession(COOKIES), true);
});

test('parseSearchTimeline keeps full long text and skips ads', () => {
  const item = (id, extra, tweet = {}) => ({ content: { itemContent: { ...extra, tweet_results: { result: { rest_id: id, legacy: { full_text: 'pendek &lt;3', created_at: 'Mon Dec 04 14:38:54 +0000 2023' }, ...tweet } } } } });
  const entries = [
    item('1', {}, { note_tweet: { note_tweet_results: { result: { text: 'teks panjang utuh' } } } }),
    item('2', { promotedMetadata: {} }),
    { content: { value: 'cursor' } },
    { content: { itemContent: { tweet_results: { result: { tweet: item('3', {}).content.itemContent.tweet_results.result } } } } }
  ];
  const tweets = parseSearchTimeline({ data: { search_by_raw_query: { search_timeline: { timeline: { instructions: [{ entries }] } } } } });
  assert.deepEqual(tweets.map((t) => [t.id, t.text]), [['1', 'teks panjang utuh'], ['3', 'pendek <3']]);
  assert.equal(tweets[0].created_at, '2023-12-04T14:38:54.000Z');
  assert.equal(parseSearchTimeline({ errors: [] }), null);
});

test('crawling without a session fails before opening a browser', async () => {
  await assert.rejects(new PlaywrightCrawler({}).crawlTweets('uji', 10), { code: 'LOGIN_REQUIRED', retryable: false });
});

test('browser crawl against a fake X page', async (t) => {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  const browser = await chromium.launch({ executablePath }).catch(() => null);
  if (!browser) return t.skip('Chromium tidak tersedia');
  await browser.close();

  const crawl = async (site, target, config = {}) => {
    const saved = [];
    const crawler = new PlaywrightCrawler({
      xCookies: COOKIES, onContext: site.onContext, minScrollDelay: 100, maxScrollDelay: 150,
      resultTimeoutMs: 4000, onTweets: (tweets, state) => { saved.push(...tweets); saved.state = state; }, ...config
    });
    const result = await crawler.crawlTweets('uji', target).catch((error) => ({ error }));
    assert.equal(new Set(saved.map((x) => x.id)).size, saved.length, 'tidak boleh ada duplikat');
    return { ...result, saved };
  };

  await Promise.all([
    t.test('continues into older dates when one search stops loading', async () => {
      const site = fakeX({ tweets: makeTweets(500), maxPerSearch: 150 });
      const { reason, saved } = await crawl(site, 300);
      assert.equal(reason, 'target');
      assert.equal(saved.length, 300);
      assert.ok(site.searches.length > 1);
      assert.deepEqual([saved[0].text, saved[0].likes], ['Tweet nomor 0 & isinya', 3]);
    }),
    t.test('collects everything in a date range, then reports it as exhausted', async () => {
      const { reason, saved } = await crawl(fakeX({ tweets: makeTweets(400) }), 500, { sinceDate: '2026-06-28', untilDate: '2026-06-29' });
      assert.equal(reason, 'exhausted');
      assert.equal(saved.length, 80);
    }),
    t.test('reads the page itself without gaps when the data format is unknown', async () => {
      const tweets = makeTweets(100);
      const { saved } = await crawl(fakeX({ tweets, readable: false }), 100);
      assert.equal(saved.length, 100);
      assert.deepEqual([saved[0].text, saved[0].likes, saved[0].created_at], ['Tweet nomor 0 & isinya', 3, new Date(tweets[0].time).toISOString()]);
    }),
    t.test('waits for the rate limit to reset and then carries on', async () => {
      const messages = [];
      const site = fakeX({
        tweets: makeTweets(200),
        intercept: (n) => n === 3 && { status: 429, headers: { 'x-rate-limit-reset': String(Math.ceil(Date.now() / 1000) + 1) }, body: '' }
      });
      const { reason, saved } = await crawl(site, 120, { onStatus: (m) => messages.push(m) });
      assert.equal(reason, 'target');
      assert.equal(saved.length, 120);
      assert.match(messages[0], /Batas permintaan X/);
    }),
    t.test('keeps what was saved when the session dies, and resumes without duplicates', async () => {
      const tweets = makeTweets(200);
      const first = await crawl(fakeX({ tweets, intercept: (n) => n > 2 && { status: 401, body: '' } }), 100);
      assert.equal(first.error.code, 'LOGIN_REQUIRED');
      assert.equal(first.saved.length, 40);
      const second = await crawl(fakeX({ tweets }), 60, { knownIds: first.saved.map((x) => x.id), resumeUntil: first.saved.state.resumeUntil });
      const ids = new Set([...first.saved, ...second.saved].map((x) => x.id));
      assert.equal(ids.size, 100);
    }),
    t.test('reports a search without results right away', async () => {
      const { reason, saved } = await crawl(fakeX({}), 20, { resultTimeoutMs: 60000 });
      assert.deepEqual([reason, saved.length], ['exhausted', 0]);
    }),
    t.test('tells a changed page apart from a dead session', async () => {
      const changed = await crawl(fakeX({ html: '<a href="/home">Home</a>' }), 20);
      assert.deepEqual([changed.error.code, changed.error.retryable], ['FORMAT_CHANGED', false]);
      const dead = await crawl(fakeX({ html: '<script>if (location.pathname === "/search") location = "/i/jf/onboarding/web?mode=login"</script>' }), 20);
      assert.equal(dead.error.code, 'LOGIN_REQUIRED');
    }),
    t.test('stops when cancelled', async () => {
      let saved = 0;
      const { reason } = await crawl(fakeX({ tweets: makeTweets(500) }), 500, { onTweets: (x) => { saved += x.length; }, isCancelled: () => saved >= 40 });
      assert.equal(reason, 'cancelled');
      assert.ok(saved < 500);
    }),
    t.test('reports a page that never loads as retryable', async () => {
      const { error } = await crawl(fakeX({ tweets: makeTweets(50), intercept: () => ({ status: 500, body: '' }) }), 20);
      assert.deepEqual([error.code, error.retryable], ['LOAD_FAILED', true]);
    })
  ]);
});
