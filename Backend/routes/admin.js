/** Dasbor admin: ringkasan, pengguna, antrean crawler, dan catatan aktivitas. Semua rute khusus admin. */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const express = require('express');
const { getDb } = require('../config/mysql-database');
const AuditLogger = require('../utils/auditLogger');
const { DEMO_EMAIL_DOMAIN, isDemoEmail } = require('../utils/demoAccount');
const { deviceLabel } = require('../utils/deviceLabel');
const { cancelCrawlJob, stopAllJobs } = require('../utils/job-queue');
const { routeHandler } = require('../utils/routeHandler');

const router = express.Router();

const ROLES = ['user', 'admin'];
const LOGIN_ACTIONS = "'AUTH_LOGIN_SUCCESS', 'AUTH_REGISTER_SUCCESS', 'AUTH_DEMO_LOGIN'";
const DEMO_PATTERN = `%${DEMO_EMAIL_DOMAIN}`;

const fail = (res, status, error) => res.status(status).json({ success: false, error });

/** Kata sandi sementara; hanya hash-nya yang disimpan. */
const temporaryPassword = () => crypto.randomBytes(9).toString('base64url');

const audit = (req, action, metadata) => AuditLogger.logCredentialAccess(
  req.user.userId, action, req.ip, req.get('User-Agent'), metadata
);

/** LIMIT/OFFSET tidak bisa berupa parameter, jadi dipastikan bilangan bulat di sini. */
function pageOf(query, limit) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  return { page, clause: `LIMIT ${limit} OFFSET ${(page - 1) * limit}` };
}

const where = (conditions) => (conditions.length ? `WHERE ${conditions.join(' AND ')}` : '');

// ── Ringkasan ───────────────────────────────────────────────────────────────

/** GET /stats — akun demo dan isinya dihitung terpisah. */
router.get('/stats', routeHandler('Gagal memuat ringkasan', async (req, res) => {
  const [[stats]] = await getDb().execute(
    `SELECT
       (SELECT COUNT(*) FROM users WHERE email NOT LIKE ?) AS users,
       (SELECT COUNT(*) FROM users WHERE email LIKE ?) AS demoAccounts,
       (SELECT COUNT(*) FROM analysis_history h JOIN users u ON u.id = h.user_id WHERE u.email NOT LIKE ?) AS analyses,
       (SELECT COUNT(*) FROM crawler_tweets) AS tweets,
       (SELECT COUNT(*) FROM crawler_jobs WHERE status IN ('queued', 'processing')) AS activeJobs`,
    [DEMO_PATTERN, DEMO_PATTERN, DEMO_PATTERN]
  );
  res.json({ success: true, stats });
}));

// ── Pengguna ────────────────────────────────────────────────────────────────

/** GET /users?search=&role=&account=real|demo&page= */
router.get('/users', routeHandler('Gagal memuat pengguna', async (req, res) => {
  const limit = 10;
  const { page, clause } = pageOf(req.query, limit);
  const search = String(req.query.search || '').trim();
  const conditions = [`u.email ${req.query.account === 'demo' ? '' : 'NOT'} LIKE ?`];
  const params = [DEMO_PATTERN];
  if (search) {
    conditions.push('(u.username LIKE ? OR u.email LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }
  if (ROLES.includes(req.query.role)) {
    conditions.push('u.role = ?');
    params.push(req.query.role);
  }

  const db = getDb();
  const [[{ total }]] = await db.execute(`SELECT COUNT(*) AS total FROM users u ${where(conditions)}`, params);
  const [users] = await db.execute(
    `SELECT u.id, u.username, u.email, u.role, u.is_active, u.created_at,
            (SELECT COUNT(*) FROM analysis_history WHERE user_id = u.id) AS analyses,
            (SELECT COUNT(*) FROM user_sessions WHERE user_id = u.id AND expires_at > NOW()) AS sessions,
            (SELECT MAX(created_at) FROM audit_logs WHERE user_id = u.id AND action IN (${LOGIN_ACTIONS})) AS last_login
     FROM users u ${where(conditions)}
     ORDER BY u.created_at DESC, u.id DESC ${clause}`,
    params
  );
  res.json({
    success: true,
    users: users.map((user) => ({ ...user, is_active: Boolean(user.is_active), is_self: user.id === req.user.userId })),
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / limit))
  });
}));

/** POST /users { username, email, role } — kata sandi sementara dikirim sekali di respons ini. */
router.post('/users', routeHandler('Gagal membuat pengguna', async (req, res) => {
  const username = String(req.body.username || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const { role = 'user' } = req.body;
  if (!/^\S{3,50}$/.test(username)) return fail(res, 400, 'Nama pengguna harus 3 sampai 50 karakter tanpa spasi.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 100 || isDemoEmail(email)) {
    return fail(res, 400, 'Alamat email tidak valid.');
  }
  if (!ROLES.includes(role)) return fail(res, 400, 'Peran tidak dikenal.');

  const password = temporaryPassword();
  try {
    await getDb().execute(
      'INSERT INTO users (username, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, TRUE)',
      [username, email, await bcrypt.hash(password, 10), role]
    );
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') return fail(res, 409, 'Nama pengguna atau email sudah dipakai.');
    throw error;
  }
  await audit(req, 'ADMIN_USER_CREATED', { target: username, role });
  res.status(201).json({ success: true, username, password });
}));

/**
 * Muat pengguna sasaran ke `req.target`. Akun sendiri ditolak: admin tidak bisa mengunci dirinya,
 * sehingga selalu tersisa minimal satu admin aktif.
 */
async function loadTarget(req, res, next) {
  try {
    const [[target]] = await getDb().execute(
      'SELECT id, username, email, role FROM users WHERE id = ?', [req.params.userId]
    );
    if (!target) return fail(res, 404, 'Pengguna tidak ditemukan.');
    if (target.id === req.user.userId) return fail(res, 400, 'Akun Anda sendiri diatur lewat halaman Profil.');
    req.target = target;
    next();
  } catch (error) {
    next(error);
  }
}

const endSessions = async (userId) => {
  const [result] = await getDb().execute('DELETE FROM user_sessions WHERE user_id = ?', [userId]);
  return result.affectedRows;
};

/** PUT /users/:userId/status { isActive } — menonaktifkan juga mengakhiri sesi dan job crawl-nya. */
router.put('/users/:userId/status', loadTarget, routeHandler('Gagal mengubah status', async (req, res) => {
  const { id, username } = req.target;
  const { isActive } = req.body;
  if (typeof isActive !== 'boolean') return fail(res, 400, 'Status tidak valid.');
  await getDb().execute('UPDATE users SET is_active = ? WHERE id = ?', [isActive, id]);
  if (!isActive) {
    await endSessions(id);
    await stopAllJobs(id, 'admin');
  }
  await audit(req, isActive ? 'ADMIN_USER_ACTIVATED' : 'ADMIN_USER_DEACTIVATED', { target: username });
  res.json({ success: true });
}));

/** PUT /users/:userId/role { role } */
router.put('/users/:userId/role', loadTarget, routeHandler('Gagal mengubah peran', async (req, res) => {
  const { id, username, email } = req.target;
  const { role } = req.body;
  if (!ROLES.includes(role)) return fail(res, 400, 'Peran tidak dikenal.');
  // Akun demo dibuat pengunjung anonim, jadi tidak boleh mendapat hak admin.
  if (isDemoEmail(email)) return fail(res, 400, 'Peran akun demo tidak bisa diubah.');
  await getDb().execute('UPDATE users SET role = ? WHERE id = ?', [role, id]);
  await audit(req, 'ADMIN_ROLE_CHANGED', { target: username, role });
  res.json({ success: true });
}));

/** POST /users/:userId/reset-password — kata sandi sementara dikirim sekali; semua sesinya diakhiri. */
router.post('/users/:userId/reset-password', loadTarget, routeHandler('Gagal mengatur ulang kata sandi', async (req, res) => {
  const { id, username, email } = req.target;
  if (isDemoEmail(email)) return fail(res, 400, 'Akun demo tidak memakai kata sandi.');
  const password = temporaryPassword();
  await getDb().execute('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(password, 10), id]);
  await endSessions(id);
  await audit(req, 'ADMIN_PASSWORD_RESET', { target: username });
  res.json({ success: true, username, password });
}));

/** DELETE /users/:userId/sessions — keluarkan pengguna dari semua perangkat. */
router.delete('/users/:userId/sessions', loadTarget, routeHandler('Gagal mengakhiri sesi', async (req, res) => {
  const ended = await endSessions(req.target.id);
  await audit(req, 'ADMIN_SESSIONS_ENDED', { target: req.target.username, ended });
  res.json({ success: true, ended });
}));

/** DELETE /users/:userId — semua datanya ikut terhapus lewat ON DELETE CASCADE. */
router.delete('/users/:userId', loadTarget, routeHandler('Gagal menghapus pengguna', async (req, res) => {
  await stopAllJobs(req.target.id, 'admin');
  await getDb().execute('DELETE FROM users WHERE id = ?', [req.target.id]);
  await audit(req, 'ADMIN_USER_DELETED', { target: req.target.username });
  res.json({ success: true });
}));

/** DELETE /demo-accounts */
router.delete('/demo-accounts', routeHandler('Gagal menghapus akun demo', async (req, res) => {
  const [{ affectedRows: deleted }] = await getDb().execute('DELETE FROM users WHERE email LIKE ?', [DEMO_PATTERN]);
  await audit(req, 'ADMIN_DEMO_CLEARED', { deleted });
  res.json({ success: true, deleted });
}));

// ── Crawler ─────────────────────────────────────────────────────────────────

/** GET /crawler-jobs?status=active&page= — job semua pengguna, yang berjalan lebih dulu. */
router.get('/crawler-jobs', routeHandler('Gagal memuat job crawler', async (req, res) => {
  const limit = 15;
  const { page, clause } = pageOf(req.query, limit);
  const filter = req.query.status === 'active' ? "WHERE j.status IN ('queued', 'processing')" : '';
  const db = getDb();
  const [[{ total }]] = await db.execute(`SELECT COUNT(*) AS total FROM crawler_jobs j ${filter}`);
  const [jobs] = await db.execute(
    `SELECT j.job_id, j.keyword, j.status, j.collected_count, j.target_count, j.created_at,
            DATE_FORMAT(j.since_date, '%Y-%m-%d') AS since_date, DATE_FORMAT(j.until_date, '%Y-%m-%d') AS until_date,
            u.username, p.status_message
     FROM crawler_jobs j
     JOIN users u ON u.id = j.user_id
     LEFT JOIN crawler_job_progress p ON p.job_id = j.job_id
     ${filter}
     ORDER BY j.status = 'processing' DESC, j.status = 'queued' DESC, j.id DESC ${clause}`
  );
  res.json({ success: true, jobs, total, page, totalPages: Math.max(1, Math.ceil(total / limit)) });
}));

/** POST /crawler-jobs/:jobId/cancel */
router.post('/crawler-jobs/:jobId/cancel', routeHandler('Gagal membatalkan job', async (req, res) => {
  const [[job]] = await getDb().execute(
    `SELECT j.job_id, j.keyword, j.status, u.username
     FROM crawler_jobs j JOIN users u ON u.id = j.user_id WHERE j.job_id = ?`,
    [req.params.jobId]
  );
  if (!job) return fail(res, 404, 'Job tidak ditemukan.');
  if (!['queued', 'processing'].includes(job.status)) return fail(res, 409, 'Job ini sudah tidak berjalan.');
  await cancelCrawlJob(job.job_id, 'admin');
  await audit(req, 'ADMIN_JOB_CANCELLED', { target: job.username, keyword: job.keyword });
  res.json({ success: true });
}));

/** POST /crawler-jobs/stop-all — hentikan job milik semua pengguna. */
router.post('/crawler-jobs/stop-all', routeHandler('Gagal menghentikan crawler', async (req, res) => {
  const { cancelled } = await stopAllJobs(null, 'admin');
  await audit(req, 'ADMIN_JOBS_STOPPED', { cancelled });
  res.json({ success: true, cancelled });
}));

// ── Catatan aktivitas ───────────────────────────────────────────────────────

const LOG_GROUPS = {
  login: "al.action LIKE 'AUTH\\_%'",
  failed: "al.action LIKE '%FAILED%'",
  admin: "al.action LIKE 'ADMIN\\_%'"
};

/** GET /audit-logs?group=login|failed|admin&search=&page= */
router.get('/audit-logs', routeHandler('Gagal memuat catatan aktivitas', async (req, res) => {
  const limit = 20;
  const { page, clause } = pageOf(req.query, limit);
  const search = String(req.query.search || '').trim();
  const conditions = [];
  const params = [];
  if (Object.hasOwn(LOG_GROUPS, req.query.group)) conditions.push(LOG_GROUPS[req.query.group]);
  if (search) {
    conditions.push('(u.username LIKE ? OR al.ip_address LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }
  const source = `FROM audit_logs al LEFT JOIN users u ON u.id = al.user_id ${where(conditions)}`;

  const db = getDb();
  const [[{ total }]] = await db.execute(`SELECT COUNT(*) AS total ${source}`, params);
  const [logs] = await db.execute(
    `SELECT al.id, al.action, al.ip_address, al.user_agent, al.metadata, al.created_at, u.username
     ${source} ORDER BY al.id DESC ${clause}`,
    params
  );
  res.json({
    success: true,
    logs: logs.map(({ user_agent: userAgent, ...log }) => ({ ...log, device: deviceLabel(userAgent) })),
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / limit))
  });
}));

/** GET /suspicious-logins — tiga kali gagal login atau lebih dalam 24 jam, per akun dan alamat IP. */
router.get('/suspicious-logins', routeHandler('Gagal memuat percobaan login', async (req, res) => {
  const [logins] = await getDb().execute(
    `SELECT u.username, al.ip_address, COUNT(*) AS attempts, MAX(al.created_at) AS last_attempt
     FROM audit_logs al
     JOIN users u ON u.id = al.user_id
     WHERE al.action = 'AUTH_LOGIN_FAILED' AND al.created_at >= DATE_SUB(NOW(), INTERVAL 24 HOUR)
     GROUP BY u.id, al.ip_address
     HAVING attempts >= 3
     ORDER BY attempts DESC
     LIMIT 10`
  );
  res.json({ success: true, logins });
}));

module.exports = router;
