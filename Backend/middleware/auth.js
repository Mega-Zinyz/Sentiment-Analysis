const jwt = require('jsonwebtoken');
const { getDb } = require('../config/mysql-database');
const { isBlockedForDemo } = require('../utils/demoAccount');
const JWT_SECRET = require('../utils/jwtSecret');

const bearerToken = (req) => req.headers.authorization?.split(' ')[1];

const toRequestUser = ({ id, username, email, role }) => ({ userId: id, username, email, role });

/** Baris pengguna pemilik token, atau null bila sesinya berakhir atau akunnya nonaktif. Melempar bila JWT tidak sah. */
async function findSessionUser(token) {
  const { userId } = jwt.verify(token, JWT_SECRET);
  const db = getDb();
  const [[session]] = await db.execute(
    'SELECT id FROM user_sessions WHERE token = ? AND expires_at > NOW() LIMIT 1', [token]
  );
  if (!session) return null;
  const [[user]] = await db.execute('SELECT * FROM users WHERE id = ? AND is_active = TRUE', [userId]);
  return user || null;
}

/** Wajib login. Token boleh lewat `?token=` untuk tautan unduhan langsung. */
async function authenticateToken(req, res, next) {
  const token = bearerToken(req) || req.query.token;
  if (!token) return res.status(401).json({ error: 'Access token required' });

  try {
    const user = await findSessionUser(token);
    if (!user) return res.status(401).json({ error: 'Invalid or expired token' });
    if (isBlockedForDemo(user, req.method, req.originalUrl)) {
      return res.status(403).json({ error: 'Fitur ini dinonaktifkan di akun demo.' });
    }
    req.user = toRequestUser(user);
  } catch (error) {
    console.error('❌ Authentication error:', error.message);
    return res.status(403).json({ error: 'Invalid token' });
  }
  next();
}

/** Dipasang setelah authenticateToken. */
function requireAdmin(req, res, next) {
  if (req.user?.role === 'admin') return next();
  res.status(403).json({ error: 'Admin access required' });
}

/** Boleh tanpa login; `req.user` bernilai null bila token tidak ada atau tidak berlaku. */
async function optionalAuth(req, res, next) {
  const token = bearerToken(req);
  const user = token ? await findSessionUser(token).catch(() => null) : null;
  req.user = user && toRequestUser(user);
  next();
}

module.exports = { authenticateToken, requireAdmin, optionalAuth };
