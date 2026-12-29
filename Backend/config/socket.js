const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const JWT_SECRET = require('../utils/jwtSecret');
const logger = require('../utils/logger');
const { isOriginAllowed } = require('../middleware/cors');

/** Socket.IO untuk progres real-time. Tiap pengguna masuk ke ruang `user:<id>` miliknya sendiri. */
function createSocketServer(server) {
  const io = new Server(server, {
    cors: {
      origin: (origin, callback) => callback(null, isOriginAllowed(origin)),
      methods: ['GET', 'POST'],
      credentials: true
    }
  });

  io.on('connection', (socket) => {
    logger.info(`📱 Client connected: ${socket.id}`);

    // Klien mengirim JWT lewat 'authenticate' sebelum menerima event apa pun.
    socket.on('authenticate', ({ token } = {}) => {
      try {
        if (!token) throw new Error('No token');
        const userId = String(jwt.verify(token, JWT_SECRET).userId);
        socket.join(`user:${userId}`);
        socket.emit('authenticated', { userId });
        logger.info(`🔐 Socket ${socket.id} authenticated as user ${userId}`);
      } catch (error) {
        logger.warn(`⚠️  Socket auth failed (${socket.id}): ${error.message}`);
      }
    });

    socket.on('disconnect', () => logger.info(`📱 Client disconnected: ${socket.id}`));
  });

  return io;
}

module.exports = { createSocketServer };
