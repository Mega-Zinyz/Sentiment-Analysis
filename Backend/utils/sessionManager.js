const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../config/mysql-database');
const JWT_SECRET = require('./jwtSecret');
const { deviceLabel } = require('./deviceLabel');
const { cleanupDemoAccounts } = require('./demoAccount');

const HOUR = 60 * 60 * 1000;

class SessionManager {
  /**
   * Buat token dan sesi baru. Satu browser hanya menyimpan satu token, jadi sesi lama
   * dari `deviceId` yang sama (termasuk milik akun lain) tidak terpakai lagi dan dihapus.
   * @returns {Promise<string>} token JWT
   */
  static async startSession({ id, username, role }, { ttlHours, deviceId, userAgent }) {
    const sessionId = uuidv4();
    // jwtid membuat token selalu unik, walaupun dua login terjadi di detik yang sama.
    const token = jwt.sign(
      { userId: id, username, role }, JWT_SECRET, { expiresIn: `${ttlHours}h`, jwtid: sessionId }
    );
    const device = /^[\w-]{16,64}$/.test(deviceId) ? deviceId : null;
    const db = getDb();
    await db.execute(
      `INSERT INTO user_sessions (id, user_id, token, device_id, user_agent, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NOW())`,
      [sessionId, id, token, device, userAgent?.slice(0, 255) ?? null, new Date(Date.now() + ttlHours * HOUR)]
    );
    if (device) {
      await db.execute('DELETE FROM user_sessions WHERE device_id = ? AND id <> ?', [device, sessionId]);
    }
    return token;
  }

  /**
   * Clean up expired sessions from the database
   */
  static async cleanupExpiredSessions() {
    try {
      const db = getDb();
      const [result] = await db.execute(
        'DELETE FROM user_sessions WHERE expires_at < NOW()'
      );
      
      const deletedCount = result.affectedRows;
      if (deletedCount > 0) {
        console.log(`🧹 Cleaned up ${deletedCount} expired sessions`);
      }
      
      return deletedCount;
    } catch (error) {
      console.error('❌ Error cleaning up expired sessions:', error);
      return 0;
    }
  }

  /** Sesi yang masih berlaku, dengan penanda sesi milik `currentToken`. */
  static async getUserActiveSessions(userId, currentToken) {
    const [sessions] = await getDb().execute(
      `SELECT id, token, user_agent, expires_at, created_at
       FROM user_sessions
       WHERE user_id = ? AND expires_at > NOW()
       ORDER BY created_at DESC`,
      [userId]
    );
    return sessions
      .map(({ token, user_agent: userAgent, ...session }) => ({
        ...session, status: 'active', device: deviceLabel(userAgent), current: token === currentToken
      }))
      .sort((a, b) => b.current - a.current);
  }

  /**
   * Revoke specific session
   */
  static async revokeSession(sessionId, userId) {
    try {
      const db = getDb();
      const [result] = await db.execute(
        'DELETE FROM user_sessions WHERE id = ? AND user_id = ?',
        [sessionId, userId]
      );
      
      return result.affectedRows > 0;
    } catch (error) {
      console.error('❌ Error revoking session:', error);
      return false;
    }
  }

  /**
   * Revoke all sessions for a user except current
   */
  static async revokeOtherSessions(userId, currentToken) {
    try {
      const db = getDb();
      const [result] = await db.execute(
        'DELETE FROM user_sessions WHERE user_id = ? AND token != ?',
        [userId, currentToken]
      );
      
      return result.affectedRows;
    } catch (error) {
      console.error('❌ Error revoking other sessions:', error);
      return 0;
    }
  }

  /**
   * Get session statistics
   */
  static async getSessionStats() {
    try {
      const db = getDb();
      const [stats] = await db.execute(`
        SELECT 
          COUNT(*) as total_sessions,
          COUNT(CASE WHEN expires_at > NOW() THEN 1 END) as active_sessions,
          COUNT(CASE WHEN expires_at <= NOW() THEN 1 END) as expired_sessions,
          COUNT(DISTINCT user_id) as unique_users
        FROM user_sessions
      `);
      
      return stats[0] || { total_sessions: 0, active_sessions: 0, expired_sessions: 0, unique_users: 0 };
    } catch (error) {
      console.error('❌ Error getting session stats:', error);
      return { total_sessions: 0, active_sessions: 0, expired_sessions: 0, unique_users: 0 };
    }
  }

  /**
   * Auto cleanup job - run periodically
   */
  static startCleanupJob(intervalMinutes = 60) {
    // Run cleanup immediately
    this.cleanupExpiredSessions();
    cleanupDemoAccounts();
    
    // Schedule periodic cleanup
    const interval = intervalMinutes * 60 * 1000; // Convert to milliseconds
    setInterval(() => {
      this.cleanupExpiredSessions();
      cleanupDemoAccounts();
    }, interval);
    
    console.log(`🔄 Session cleanup job started (every ${intervalMinutes} minutes)`);
  }
}

module.exports = SessionManager;