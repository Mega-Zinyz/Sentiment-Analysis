const cors = require('cors');
const logger = require('../utils/logger');

const DEFAULT_ORIGINS = 'http://localhost:4200,http://127.0.0.1:4200,http://localhost,http://localhost:80';

const allowedOrigins = (process.env.ALLOWED_ORIGINS || DEFAULT_ORIGINS)
  .split(',').map((origin) => origin.trim()).filter(Boolean);

if (allowedOrigins.some((origin) => ['*', 'http://*', 'https://*'].includes(origin))) {
  logger.warn('CORS: ALLOWED_ORIGINS memakai wildcard yang mengizinkan hampir semua situs.');
}

/**
 * Pola yang didukung: alamat persis, `*`, `http://*`, `https://*`, dan `*.domain.com`
 * (domain itu sendiri beserta semua subdomainnya).
 */
function isOriginAllowed(origin, patterns = allowedOrigins) {
  if (!origin) return true; // same-origin, aplikasi mobile, Postman
  const hostname = URL.canParse(origin) ? new URL(origin).hostname : '';

  return patterns.some((pattern) => {
    if (pattern === '*' || pattern === origin) return true;
    if (pattern === 'http://*' || pattern === 'https://*') return origin.startsWith(pattern.slice(0, -1));
    if (pattern.startsWith('*.')) return hostname === pattern.slice(2) || hostname.endsWith(pattern.slice(1));
    return false;
  });
}

const corsOptions = {
  origin(origin, callback) {
    if (isOriginAllowed(origin)) return callback(null, true);
    logger.warn('CORS blocked origin', { origin, allowedOrigins });
    callback(new Error('Not allowed by CORS'));
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'Accept'],
  credentials: true
};

module.exports = { corsMiddleware: cors(corsOptions), isOriginAllowed };
