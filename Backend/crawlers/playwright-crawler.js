const { chromium } = require('playwright');
const winston = require('winston');
const { withRetry } = require('../utils/requestGuard');
const { parseSearchTimeline, parseSearchPage, extractTweetsFromDom } = require('./x-timeline');

const logger = winston.createLogger({
  level: 'info',
  format: winston.format.json(),
  transports: [new winston.transports.Console()]
});

const TWEET = 'article:has(a[href*="/status/"])';
const SEARCH_API = /\/graphql\/[^/]+\/Search/; // SearchTimeline, lalu SearchByRawQuery sejak akhir 2026
const LOGGED_IN = 'a[href="/home"], a[href="/notifications"]';
const EMPTY_STATE = '[data-testid="empty_state_header_text"], [data-testid="emptyState"]';
const LOGIN_WALL = '[data-testid="LoginForm"], [data-testid="login-dialog"], [aria-label="Sign in to X"], input[autocomplete="username"]';

const DEFAULTS = {
  timeout: 30000,
  resultTimeoutMs: 25000,     // menunggu hasil pertama muncul
  minScrollDelay: 2500,
  maxScrollDelay: 4500,
  maxEmptyScrolls: 4,         // berhenti setelah sekian scroll tanpa tweet baru
  maxWindows: 12,             // berapa kali pencarian dilanjutkan ke tanggal lebih lama
  maxRateLimitWaits: 2,
  maxRateLimitWaitMs: 16 * 60 * 1000
};

/** `retryable` menentukan apakah antrean boleh mencoba lagi secara otomatis. */
class CrawlError extends Error {
  constructor(code, message, retryable) {
    super(message);
    this.name = 'CrawlError';
    this.code = code;
    this.retryable = retryable;
  }
}

const loginRequired = () => new CrawlError(
  'LOGIN_REQUIRED', 'Cookie X tidak ada atau sudah kedaluwarsa. Perbarui cookie di halaman Profil, lalu lanjutkan job.', false
);

const toDay = (date) => new Date(date).toISOString().slice(0, 10);
const addDays = (day, days) => toDay(Date.parse(day) + days * 86400000);

/**
 * Tanggal `until:` untuk pencarian lanjutan, atau null bila sudah tidak ada lagi.
 * `until:` eksklusif: hari tweet terlama diulang sekali supaya sisanya ikut terambil,
 * lalu dilewati bila tidak ada kemajuan.
 */
function nextUntil(oldest, currentUntil, sinceDate) {
  const day = toDay(oldest);
  const next = !currentUntil || addDays(day, 1) < currentUntil ? addDays(day, 1) : day;
  if (currentUntil && next >= currentUntil) return null;
  return sinceDate && next <= sinceDate ? null : next;
}

function normalizeCookies(cookies) {
  const sameSite = { none: 'None', no_restriction: 'None', strict: 'Strict' };
  return cookies.filter((c) => c.name && c.value).map((c) => {
    const cookie = {
      name: c.name,
      value: c.value,
      domain: c.domain || '.x.com',
      path: c.path || '/',
      sameSite: sameSite[(c.sameSite || '').toLowerCase()] || 'Lax',
      secure: Boolean(c.secure),
      httpOnly: Boolean(c.httpOnly)
    };
    const expires = c.expirationDate || c.expires;
    if (expires > 0) cookie.expires = Math.floor(expires);
    return cookie;
  });
}

/** Cookie `auth_token` adalah penanda login X; tanpanya pencarian selalu ditolak. */
function hasValidSession(cookies) {
  return Array.isArray(cookies) && normalizeCookies(cookies)
    .some((c) => c.name === 'auth_token' && (!c.expires || c.expires * 1000 > Date.now()));
}

class PlaywrightCrawler {
  /**
   * @param {object} config sinceDate, untilDate (YYYY-MM-DD, inklusif), xCookies,
   *   resumeUntil, knownIds, isCancelled(), onTweets(tweets, state), onStatus(message)
   */
  constructor(config = {}) {
    this.config = { headless: true, ...DEFAULTS, ...config };
    this.config.userAgent = config.userAgent || this.getRandomUserAgent();
    this.browser = null;
    this.context = null;
    this.page = null;
    this.captured = [];          // tweet dari respons API pencarian, belum diproses
    this.apiReadable = false;
    this.noResults = false;      // X menjawab, tetapi tidak ada tweet yang cocok
    this.rateLimitedUntil = 0;
    this.sessionRejected = false;
  }

  getRandomUserAgent() {
    // Modern Chrome user agents (2024) — old UA strings trigger bot detection
    const userAgents = [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4_1) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Safari/605.1.15',
    ];
    return userAgents[Math.floor(Math.random() * userAgents.length)];
  }

  /**
   * Initialize browser with anti-detection measures at context level
   */
  async initialize() {
    try {
      logger.info('🌐 Initializing Playwright browser...');

      const launchOptions = {
        headless: this.config.headless,
        // Use system Chromium in Docker; falls back to Playwright's own browser in local dev
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-blink-features=AutomationControlled',
          '--disable-dev-shm-usage',
          '--disable-web-security',
          '--lang=en-US',
          '--disable-extensions',
          '--disable-plugins',
          '--disable-background-networking',
          '--disable-background-timer-throttling',
          '--disable-renderer-backgrounding',
          '--disable-default-apps',
          '--no-first-run',
          '--blink-settings=imagesEnabled=false',
          '--disable-features=AcceptCHFrame,AudioServiceOutOfProcess',
          '--disable-ipc-flooding-protection',
        ]
      };

      this.browser = await chromium.launch(launchOptions);

      // Create browser context with realistic headers and locale
      const contextOptions = {
        userAgent: this.config.userAgent,
        viewport: { width: 1280, height: 720 },
        locale: 'en-US',
        timezoneId: 'America/New_York',
        extraHTTPHeaders: {
          'Accept-Language': 'en-US,en;q=0.9',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'sec-ch-ua': '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
          'sec-ch-ua-mobile': '?0',
          'sec-ch-ua-platform': '"Windows"',
        }
      };

      this.context = await this.browser.newContext(contextOptions);
      this.context.on('page', async (page) => {
        page.on('dialog', async dialog => {
          logger.warn(`⚠️  Browser dialog blocked: ${dialog.type()} - ${dialog.message()}`);
          await dialog.dismiss().catch(() => {});
        });
      });

      // Inject anti-detection scripts into every page in this context
      await this.context.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
        Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
        Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
        // Spoof chrome runtime to look like a real browser
        window.chrome = { runtime: {}, loadTimes: () => {}, csi: () => {} };
      });

      if (this.config.onContext) await this.config.onContext(this.context);
      logger.info('✅ Browser initialized successfully');
    } catch (error) {
      logger.error('❌ Failed to initialize browser:', error);
      throw error;
    }
  }

  async createPage() {
    this.page = await this.context.newPage();

    // Gambar, font, dan media tidak dibutuhkan untuk mengambil teks.
    await this.page.route('**/*', (route) => (
      ['image', 'media', 'font', 'stylesheet'].includes(route.request().resourceType())
        ? route.abort()
        : route.fallback()
    ));
    this.page.on('response', (response) => this.captureResponse(response));
  }

  /**
   * Hasil pencarian datang sebagai JSON: bagian pertama di dalam HTML, sisanya lewat API. Membacanya lebih lengkap daripada
   * membaca tampilan, karena X hanya menaruh sebagian tweet di halaman pada satu waktu.
   */
  async captureResponse(response) {
    const isPage = response.request().resourceType() === 'document';
    if (!isPage && !SEARCH_API.test(response.url())) return;
    const status = response.status();
    if (status === 429) {
      const reset = Number(response.headers()['x-rate-limit-reset']) * 1000;
      this.rateLimitedUntil = reset > Date.now() ? reset : Date.now() + 15 * 60 * 1000;
    } else if (status === 401 || status === 403) {
      this.sessionRejected = true;
    } else if (status === 200) {
      try {
        const tweets = isPage ? parseSearchPage(await response.text()) : parseSearchTimeline(await response.json());
        if (!tweets) return;
        if (tweets.length) this.apiReadable = true;
        this.noResults = !tweets.length;
        this.captured.push(...tweets);
      } catch (error) {
        logger.warn(`Respons pencarian tidak terbaca: ${error.message}`);
      }
    }
  }

  isCancelled() {
    return Boolean(this.config.isCancelled?.());
  }

  /** Jeda yang langsung selesai bila job dibatalkan. */
  async sleep(ms) {
    const end = Date.now() + ms;
    while (Date.now() < end && !this.isCancelled()) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(500, end - Date.now())));
    }
  }

  /**
   * Kumpulkan sampai `target` tweet baru, dari yang terbaru ke yang terlama.
   * Tweet diserahkan lewat onTweets selama proses, jadi yang sudah terkumpul tidak hilang bila gagal.
   * @returns {Promise<{collected: number, reason: 'target'|'exhausted'|'limit'|'cancelled'}>}
   */
  async crawlTweets(keyword, target) {
    if (!hasValidSession(this.config.xCookies)) throw loginRequired();

    const { sinceDate, untilDate } = this.config;
    const knownIds = new Set(this.config.knownIds);
    let until = this.config.resumeUntil || (untilDate ? addDays(untilDate, 1) : null);
    let collected = 0;
    let rateLimitWaits = 0;

    try {
      await this.initialize();
      await this.context.addCookies(normalizeCookies(this.config.xCookies));
      await this.createPage();

      for (let window = 0; window < this.config.maxWindows; window++) {
        let oldest = null;
        const accept = async (tweets) => {
          const fresh = tweets.filter((t) => !knownIds.has(t.id)).slice(0, target - collected);
          fresh.forEach((t) => knownIds.add(t.id));
          for (const { created_at } of tweets) {
            if (created_at && (!oldest || created_at < oldest)) oldest = created_at;
          }
          collected += fresh.length;
          if (fresh.length) {
            // Titik lanjut bila job terhenti: ulangi mulai dari hari tweet terlama.
            const resumeUntil = nextUntil(oldest || Date.now(), until, null) || until;
            await this.config.onTweets?.(fresh, { collected, resumeUntil });
          }
          return collected >= target;
        };

        const outcome = await this.collectWindow(this.buildSearchUrl(keyword, until), accept);
        logger.info(`Pencarian ${window + 1}: ${outcome}, ${collected}/${target} tweet`);

        if (outcome === 'target' || outcome === 'cancelled') return { collected, reason: outcome };

        if (outcome === 'rate_limited') {
          const waitMs = this.rateLimitedUntil - Date.now() + 5000;
          if (++rateLimitWaits > this.config.maxRateLimitWaits || waitMs > this.config.maxRateLimitWaitMs) {
            throw new CrawlError('RATE_LIMITED', 'Batas permintaan X tercapai. Lanjutkan job ini nanti.', false);
          }
          const resetTime = new Date(this.rateLimitedUntil).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' });
          await this.config.onStatus?.(`Batas permintaan X tercapai, menunggu sampai ${resetTime} WIB`);
          await this.sleep(waitMs);
          this.rateLimitedUntil = 0;
          if (this.isCancelled()) return { collected, reason: 'cancelled' };
        }

        if (!oldest) {
          if (outcome === 'rate_limited') continue; // ulangi pencarian yang sama
          return { collected, reason: 'exhausted' };
        }
        const next = nextUntil(oldest, until, sinceDate);
        if (!next) return { collected, reason: 'exhausted' };
        until = next;
        await this.sleep(this.randomScrollDelay());
      }
      return { collected, reason: 'limit' };
    } finally {
      await this.close();
    }
  }

  /**
   * Buka satu pencarian dan scroll sampai habis.
   * @returns {Promise<'target'|'cancelled'|'rate_limited'|'end'>}
   */
  async collectWindow(url, accept) {
    this.captured = [];
    this.noResults = false;
    if (this.isCancelled()) return 'cancelled';

    await withRetry(
      () => this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.config.timeout }),
      { retries: 2, baseDelayMs: 2000, logger, operationName: 'membuka pencarian X' }
    ).catch((error) => {
      throw new CrawlError('NETWORK', `X tidak dapat dibuka: ${error.message.split('\n')[0]}`, true);
    });

    const state = await this.waitForResults();
    if (state !== 'ready') return state;

    const seen = new Set();
    for (let emptyScrolls = 0; emptyScrolls < this.config.maxEmptyScrolls;) {
      // Data API didahulukan; tampilan hanya cadangan bila format API berubah.
      const batch = new Map();
      const domTweets = this.apiReadable ? [] : await this.extractTweets();
      for (const tweet of [...domTweets, ...this.captured.splice(0)]) {
        if (!seen.has(tweet.id)) batch.set(tweet.id, tweet);
      }
      batch.forEach((_, id) => seen.add(id));
      if (batch.size && await accept([...batch.values()])) return 'target';

      if (this.isCancelled()) return 'cancelled';
      await this.assertSession();
      if (this.rateLimitedUntil > Date.now()) return 'rate_limited';

      emptyScrolls = batch.size ? 0 : emptyScrolls + 1;
      await this.scroll();
      await this.sleep(this.randomScrollDelay());
    }
    return 'end';
  }

  /** Bedakan "tidak ada hasil", "belum login", "kena batas", dan "gagal memuat". */
  async waitForResults() {
    const deadline = Date.now() + this.config.resultTimeoutMs;
    while (Date.now() < deadline) {
      if (this.isCancelled()) return 'cancelled';
      await this.assertSession();
      if (this.rateLimitedUntil > Date.now()) return 'rate_limited';
      if (this.captured.length) return 'ready';
      if (await this.page.locator(TWEET).count()) {
        await this.page.waitForTimeout(1500); // beri waktu respons API selesai dibaca
        return 'ready';
      }
      if (this.noResults || await this.page.locator(EMPTY_STATE).count()) return 'end';
      await this.page.waitForTimeout(400);
    }
    if (await this.page.locator(LOGGED_IN).count()) {
      throw new CrawlError(
        'FORMAT_CHANGED', 'Cookie masih berlaku, tetapi susunan halaman X tidak dikenali. X mungkin baru mengubah situsnya.', false
      );
    }
    throw new CrawlError('LOAD_FAILED', 'Hasil pencarian X tidak kunjung muncul.', true);
  }

  async assertSession() {
    const redirected = /^\/(login|i\/flow\/login|i\/jf\/onboarding)/.test(new URL(this.page.url()).pathname);
    if (this.sessionRejected || redirected || await this.page.locator(LOGIN_WALL).count()) throw loginRequired();
  }

  /**
   * Tanpa data API, maju satu layar per langkah: X membuang tweet yang sudah jauh dari layar.
   * Dengan data API, langsung ke ujung supaya bagian berikutnya dimuat.
   */
  async scroll() {
    if (!this.apiReadable) {
      await this.page.evaluate(() => window.scrollBy(0, window.innerHeight * 0.9));
      return;
    }
    await this.page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  }

  randomScrollDelay() {
    const { minScrollDelay, maxScrollDelay } = this.config;
    return minScrollDelay + Math.random() * (maxScrollDelay - minScrollDelay);
  }

  async extractTweets() {
    return this.page.$$eval(TWEET, extractTweetsFromDom).catch((error) => {
      logger.warn(`Tweet di halaman tidak terbaca: ${error.message}`);
      return [];
    });
  }

  buildSearchUrl(keyword, until) {
    const query = [
      keyword,
      this.config.sinceDate && `since:${this.config.sinceDate}`,
      until && `until:${until}`
    ].filter(Boolean).join(' ');
    return `https://x.com/search?q=${encodeURIComponent(query)}&src=typed_query&f=live`;
  }

  async close() {
    const { browser } = this;
    this.browser = this.context = this.page = null;
    await browser?.close().catch((error) => logger.warn(`Browser gagal ditutup: ${error.message}`));
  }
}

module.exports = PlaywrightCrawler;
module.exports.CrawlError = CrawlError;
module.exports.hasValidSession = hasValidSession;
module.exports.nextUntil = nextUntil;
