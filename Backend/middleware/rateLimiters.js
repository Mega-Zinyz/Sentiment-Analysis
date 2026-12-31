const rateLimit = require('express-rate-limit');

const MINUTE = 60 * 1000;
const limiter = (options) => rateLimit({ standardHeaders: true, legacyHeaders: false, ...options });

/** Semua permintaan API. */
const generalLimiter = limiter({
  windowMs: 15 * MINUTE,
  max: 600,
  // Halaman analisis menanyakan progres tiap 3 detik; jangan sampai itu menghabiskan jatah.
  skip: (req) => req.method === 'GET' && /\/(progress|library-progress)(\/|$)/.test(req.path),
  message: { error: 'Too Many Requests', message: 'Too many requests, please try again later.' }
});

/** Login dan registrasi: hanya percobaan gagal yang dihitung. */
const authLimiter = limiter({
  windowMs: 10 * MINUTE,
  max: 10,
  skipSuccessfulRequests: true,
  message: { error: 'Too Many Requests', message: 'Too many login attempts, please try again later.' }
});

/** Pembuatan akun demo. */
const demoLimiter = limiter({
  windowMs: 60 * MINUTE,
  max: 10,
  message: { error: 'Batas akun demo per jam sudah tercapai. Coba lagi nanti.' }
});

module.exports = { generalLimiter, authLimiter, demoLimiter };
