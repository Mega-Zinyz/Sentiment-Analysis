/**
 * Tiruan halaman pencarian X untuk pengujian, supaya tidak ada permintaan ke X sungguhan.
 * Seperti aslinya: hasil dimuat 20 per halaman, `until:` eksklusif, dan hanya
 * sebagian tweet yang ada di halaman pada satu waktu.
 */
const PAGE_SIZE = 20;
const COOKIES = [{ name: 'auth_token', value: 'uji', domain: '.x.com', secure: true }];

/** `total` tweet, `perDay` per hari, mundur dari 2026-06-30. */
function makeTweets(total, perDay = 40) {
  return Array.from({ length: total }, (_, i) => {
    const time = Date.UTC(2026, 5, 30, 23, 59) - Math.floor(i / perDay) * 86400000 - (i % perDay) * 60000;
    return { id: String(9000000 - i), text: `Tweet nomor ${i} &amp; isinya`, time };
  });
}

const toEntry = ({ id, text, time }) => ({
  content: {
    itemContent: {
      tweet_results: {
        result: {
          rest_id: id,
          core: { user_results: { result: { legacy: { screen_name: 'penguji' } } } },
          legacy: {
            full_text: text, created_at: new Date(time).toUTCString(), user_id_str: '7',
            favorite_count: 3, retweet_count: 2, reply_count: 1
          }
        }
      }
    }
  }
});

function pageScript({ api }) {
  const params = new URLSearchParams(location.search);
  const items = [];
  let cursor = 0;
  let loading = false;
  const HEIGHT = 200;

  const render = () => {
    document.body.style.height = `${Math.max(items.length * HEIGHT, 100)}px`;
    const first = Math.max(0, Math.floor(scrollY / HEIGHT) - 1);
    document.querySelector('#list').innerHTML = items.slice(first, first + 8).map((t, i) =>
      `<article data-testid="tweet" style="position:absolute;top:${(first + i) * HEIGHT}px;height:${HEIGHT}px">
         <div data-testid="tweetText">${t.text}</div>
         <a href="/penguji/status/${t.id}"><time datetime="${new Date(t.time).toISOString()}">x</time></a>
         <button data-testid="like" aria-label="3 Likes"></button>
       </article>`).join('');
  };
  const load = async () => {
    if (loading || cursor === null) return;
    loading = true;
    const response = await fetch(`/i/api/graphql/abc/${api}?cursor=${cursor}&q=${encodeURIComponent(params.get('q'))}`);
    if (response.ok) {
      const { plain, next } = await response.json();
      items.push(...plain);
      cursor = next;
      if (!items.length) document.querySelector('#list').innerHTML = '<div data-testid="empty_state_header_text">Kosong</div>';
      else render();
    }
    loading = false;
  };
  addEventListener('scroll', () => {
    render();
    if (scrollY + innerHeight > document.body.scrollHeight - 800) load();
  });
  load();
}

/**
 * @param {object} options
 *   tweets; maxPerSearch: X berhenti memuat setelah sekian tweet per pencarian;
 *   intercept(n): kembalikan {status, headers} untuk mengganti respons ke-n;
 *   api: nama endpoint, ganti untuk meniru perubahan format API
 */
function fakeX({ tweets, maxPerSearch = Infinity, intercept = () => null, api = 'SearchTimeline' }) {
  const searches = [];
  let calls = 0;

  const onContext = (context) => context.route('https://x.com/**', async (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith('/i/api/')) {
      searches.push(url.searchParams.get('q'));
      return route.fulfill({
        contentType: 'text/html',
        body: `<body style="margin:0"><div id="list"></div><script>(${pageScript})(${JSON.stringify({ api })})</script></body>`
      });
    }

    const override = intercept(++calls);
    if (override) return route.fulfill(override);

    const query = url.searchParams.get('q');
    const day = (name) => Date.parse(query.match(new RegExp(`${name}:(\\S+)`))?.[1]);
    const since = day('since') || 0;
    const until = day('until') || Infinity;
    const cursor = Number(url.searchParams.get('cursor'));
    const matches = tweets.filter((t) => t.time >= since && t.time < until).slice(0, maxPerSearch);
    const page = matches.slice(cursor, cursor + PAGE_SIZE);
    const next = cursor + PAGE_SIZE < matches.length ? cursor + PAGE_SIZE : null;
    return route.fulfill({
      json: {
        plain: page,
        next,
        data: { search_by_raw_query: { search_timeline: { timeline: { instructions: [{ entries: page.map(toEntry) }] } } } }
      }
    });
  });

  return { onContext, searches, callCount: () => calls };
}

module.exports = { COOKIES, fakeX, makeTweets };
