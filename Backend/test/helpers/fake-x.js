/**
 * Tiruan halaman pencarian X untuk pengujian, supaya tidak ada permintaan ke X sungguhan.
 * Seperti aslinya (Desember 2026): 20 hasil pertama ditanam di HTML, sisanya 20 per permintaan, `until:` eksklusif, dan hanya
 * sebagian tweet yang ada di halaman pada satu waktu.
 */
const PAGE_SIZE = 20;
const COOKIES = [{ name: 'auth_token', value: 'uji', domain: '.x.com', secure: true }];

/** `total` tweet, `perDay` per hari, mundur dari 2026-06-30. */
function makeTweets(total, perDay = 40) {
  return Array.from({ length: total }, (_, i) => {
    const time = Date.UTC(2026, 5, 30, 23, 59) - Math.floor(i / perDay) * 86400000 - (i % perDay) * 60000;
    const id = String((BigInt(time - 1288834974657) << 22n) + BigInt(total - i));
    return { id, text: `Tweet nomor ${i} &amp; isinya`, time };
  });
}

const toEntry = ({ id, text, time }) => ({
  content: {
    itemContent: {
      tweet_results: {
        result: {
          rest_id: id,
          core: { user_results: { result: { rest_id: '7', core: { screen_name: 'penguji' } } } },
          details: { full_text: text, created_at_ms: time },
          counts: { favorite_count: 3, retweet_count: 2, reply_count: 1 },
          legacy: { conversation_id_str: id, lang: 'in' }
        }
      }
    }
  }
});

function pageScript({ api, first }) {
  const params = new URLSearchParams(location.search);
  const items = [];
  let cursor = 0;
  let loading = false;
  const HEIGHT = 200;

  const render = () => {
    document.body.style.height = `${Math.max(items.length * HEIGHT, 100)}px`;
    const first = Math.max(0, Math.floor(scrollY / HEIGHT) - 1);
    document.querySelector('#list').innerHTML = items.slice(first, first + 8).map((t, i) =>
      `<article role="none" style="position:absolute;top:${(first + i) * HEIGHT}px;height:${HEIGHT}px">
         <div><span id="_R_${first + i}_-text">${t.text}</span></div>
         <a id="_R_${first + i}_-time" href="/penguji/status/${t.id}">1h</a>
         <div data-engagement-action="like"><button aria-label="3 Likes. Like"></button></div>
       </article>`).join('');
  };
  const show = ({ plain, next }) => {
    items.push(...plain);
    cursor = next;
    if (items.length) render();
    else document.querySelector('#list').textContent = 'No results';
  };
  const load = async () => {
    if (loading || cursor === null) return;
    loading = true;
    const response = await fetch(`/i/api/graphql/abc/${api}?cursor=${cursor}&q=${encodeURIComponent(params.get('q'))}`);
    if (response.ok) show(await response.json());
    loading = false;
  };
  addEventListener('scroll', () => {
    render();
    if (scrollY + innerHeight > document.body.scrollHeight - 800) load();
  });
  if (first) show(first);
  else load();
}

/**
 * @param {object} options
 *   tweets; maxPerSearch: X berhenti memuat setelah sekian tweet per pencarian;
 *   intercept(n): kembalikan {status, headers} untuk mengganti respons ke-n;
 *   readable: false untuk meniru perubahan format data, sehingga hanya tampilannya yang terbaca;
 *   html: ganti seluruh isi halaman
 */
function fakeX({ tweets = [], maxPerSearch = Infinity, intercept = () => null, readable = true, html = null }) {
  const searches = [];
  let calls = 0;

  const search = (query, cursor) => {
    const day = (name) => Date.parse(query.match(new RegExp(`${name}:(\\S+)`))?.[1]);
    const since = day('since') || 0;
    const until = day('until') || Infinity;
    const matches = tweets.filter((t) => t.time >= since && t.time < until).slice(0, maxPerSearch);
    const plain = matches.slice(cursor, cursor + PAGE_SIZE);
    const next = cursor + PAGE_SIZE < matches.length ? cursor + PAGE_SIZE : null;
    const instructions = [{ entries: [...plain.map(toEntry), { content: { cursor_type: 'Bottom', value: 'x' } }] }];
    const data = readable
      ? { search_by_raw_query: { search_timeline: { timeline: { instructions } } } }
      : { bentuk_baru: true };
    return { plain, next, data };
  };

  const onContext = (context) => context.route(/^https:\/\/(api\.)?x\.com\//, async (route) => {
    const url = new URL(route.request().url());
    const query = url.searchParams.get('q') || '';
    const isPage = route.request().resourceType() === 'document';
    if (isPage) searches.push(query);

    const override = intercept(++calls);
    if (override && !isPage) return route.fulfill(override);
    if (!isPage) return route.fulfill({ json: search(query, Number(url.searchParams.get('cursor'))) });

    const first = override ? { plain: [], next: null } : search(query, 0);
    const stream = [{ kind: 0, requestId: 2 }, { kind: 1, requestId: 2, result: { kind: 0, value: { data: first.data } } }];
    return route.fulfill({
      contentType: 'text/html',
      body: html ?? `<body style="margin:0"><div id="list"></div>
        <script type="application/json" data-graphql-request-stream>${JSON.stringify(override ? [] : stream)}</script>
        <script>(${pageScript})(${JSON.stringify({ api: 'SearchByRawQuery', first })})</script></body>`
    });
  });

  return { onContext, searches, callCount: () => calls };
}

module.exports = { COOKIES, fakeX, makeTweets };
