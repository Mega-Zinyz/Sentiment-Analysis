require('dotenv').config();

const http = require('http');
const path = require('path');
const express = require('express');

const logger = require('./utils/logger');
const { initDatabase } = require('./config/mysql-database');
const { createSocketServer } = require('./config/socket');
const { corsMiddleware } = require('./middleware/cors');
const { generalLimiter, authLimiter, demoLimiter } = require('./middleware/rateLimiters');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const { initializeQueueProcessor, setIO } = require('./utils/job-queue');
const SessionManager = require('./utils/sessionManager');
const healthRouter = require('./routes/health');
const apiRouter = require('./routes');

const PORT = process.env.PORT || 5000;
const BODY_LIMIT = '50mb';
const SESSION_CLEANUP_MINUTES = 60;

const app = express();
const server = http.createServer(app);
const io = createSocketServer(server);

app.locals.io = io;
// Nginx (jaringan Docker/privat) meneruskan IP asli lewat X-Forwarded-For. Tanpa ini
// semua pengunjung terbaca sebagai satu IP dan berbagi jatah rate limit yang sama.
app.set('trust proxy', 'loopback, linklocal, uniquelocal');

// Urutan penting: CORS menjawab preflight sebelum rate limit menghitungnya.
app.use(corsMiddleware);
app.use(express.json({ limit: BODY_LIMIT }));
app.use(express.urlencoded({ limit: BODY_LIMIT, extended: true }));
app.use('/api', generalLimiter);
app.use(['/api/auth/login', '/api/auth/register'], authLimiter);
app.use('/api/auth/demo', demoLimiter);

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'views', 'index.html')));
app.use('/health', healthRouter);
app.use('/api', apiRouter);

app.use(notFoundHandler);
app.use(errorHandler);

async function start() {
  await initDatabase();
  logger.info('✅ MySQL database initialized successfully');

  setIO(io);
  // Tidak ditunggu: server tetap menyala walaupun Redis sedang tidak tersedia.
  initializeQueueProcessor().catch((error) => logger.error(`Antrean gagal dimulai: ${error.message}`));
  SessionManager.startCleanupJob(SESSION_CLEANUP_MINUTES);

  server.listen(PORT, () => {
    logger.info(`🚀 Backend server running on http://localhost:${PORT}`, {
      port: PORT, nodeEnv: process.env.NODE_ENV || 'development'
    });
  });
}

start().catch((error) => {
  logger.error('❌ Server failed to start', { error: error.message, stack: error.stack });
  process.exit(1);
});
