const express = require('express');
const { authenticateToken, requireAdmin, optionalAuth } = require('./middleware/auth');

const admin = require('./routes/admin');
const history = require('./routes/analysisHistory');
const insights = require('./routes/analysisInsights');
const validation = require('./routes/analysisValidation');
const apiConfig = require('./routes/apiConfig');
const auth = require('./routes/auth');
const cleaning = require('./routes/dataCleaning');
const debug = require('./routes/debug');
const inset = require('./routes/insetLabeling');
const labeling = require('./routes/manualLabeling');
const profile = require('./routes/profile');
const rawDataSessions = require('./routes/rawDataSessions');
const rawDataUpload = require('./routes/rawDataUpload');
const sentiment = require('./routes/sentimentAnalysis');
const sessions = require('./routes/sessions');
const trainData = require('./routes/trainData');
const trainingUpload = require('./routes/uploadTrainingData');
const crawlerRouter = require('./routes/crawler');
const crawlerCollectionsRouter = require('./routes/crawlerCollections');
const errorLogRouter = require('./routes/errorLog');
const wordLibrariesRouter = require('./routes/wordLibraries');

const router = express.Router();
const adminOnly = [authenticateToken, requireAdmin];

router.get('/', (req, res) => {
  res.send('Sentiment Analysis API is running.');
});

// ── Autentikasi ──────────────────────────────────────────────────────────
router.post('/auth/register', auth.registerHandler);
router.post('/auth/login', auth.loginHandler);
router.post('/auth/demo', auth.demoLoginHandler);
router.post('/auth/logout', auth.logoutHandler);
router.get('/auth/profile', authenticateToken, auth.profileHandler);

// ── Data latih ───────────────────────────────────────────────────────────
router.get('/train-data', authenticateToken, trainData.getTrainDataHandler);
router.post('/train-data', authenticateToken, trainData.saveTrainDataHandler);
router.post('/upload-training-data', authenticateToken, trainingUpload.upload.single('csvFile'), trainingUpload.uploadTrainingDataHandler);
router.get('/dataset-stats', authenticateToken, trainingUpload.getDatasetStatsHandler);

// ── Konfigurasi API ──────────────────────────────────────────────────────
router.get('/check-credentials', optionalAuth, apiConfig.checkCredentialsHandler);
router.post('/validate-credentials', authenticateToken, apiConfig.validateCredentialsHandler);
router.post('/configure-credentials', authenticateToken, apiConfig.configureCredentialsHandler);
router.get('/credentials-status', optionalAuth, apiConfig.getCredentialsStatusHandler);
router.delete('/credentials', authenticateToken, apiConfig.deleteCredentialsHandler);

// ── Admin ────────────────────────────────────────────────────────────────
router.get('/admin/stats', adminOnly, admin.getSystemStatsHandler);
router.get('/admin/users', adminOnly, admin.getUsersHandler);
router.get('/admin/users/:userId/analytics', adminOnly, admin.getUserAnalyticsHandler);
router.get('/admin/analytics', adminOnly, admin.getSystemAnalyticsHandler);
router.get('/admin/audit-logs', adminOnly, admin.getAuditLogsHandler);
router.get('/admin/suspicious-activities', adminOnly, admin.getSuspiciousActivitiesHandler);
router.put('/admin/users/:userId/status', adminOnly, admin.toggleUserStatusHandler);
router.put('/admin/users/:userId/role', adminOnly, admin.updateUserRoleHandler);
router.delete('/admin/users/:userId', adminOnly, admin.deleteUserHandler);

// ── Riwayat analisis ─────────────────────────────────────────────────────
router.get('/analysis-history', authenticateToken, history.getAnalysisHistoryHandler);
router.get('/analysis-history/stats', authenticateToken, history.getAnalysisStatsHandler);
router.get('/analysis-history/latest-metrics', authenticateToken, history.getLatestModelMetricsHandler);
router.get('/analysis-history/:analysisId/details', authenticateToken, history.getAnalysisDetailsHandler);
router.get('/analysis-history/:analysisId/export/excel', authenticateToken, history.exportAnalysisExcelHandler);
router.get('/analysis-history/:analysisId/insights', authenticateToken, insights.getAnalysisInsightsHandler);
router.post('/analysis-history/:analysisId/validation/sample', authenticateToken, validation.createValidationSampleHandler);
router.get('/analysis-history/:analysisId/validation', authenticateToken, validation.getValidationHandler);
router.post('/analysis-history/:analysisId/validation/label', authenticateToken, validation.submitValidationLabelHandler);
router.get('/analysis-history/:analysisId/validation/metrics', authenticateToken, validation.getValidationMetricsHandler);
router.delete('/analysis-history/:analysisId/validation', authenticateToken, validation.resetValidationHandler);
router.delete('/analysis-history/:analysisId', authenticateToken, history.deleteAnalysisHandler);

// ── Profil ───────────────────────────────────────────────────────────────
router.get('/profile', authenticateToken, profile.getProfileHandler);
router.put('/profile', authenticateToken, profile.updateProfileHandler);
router.put('/profile/password', authenticateToken, profile.changePasswordHandler);
router.get('/profile/api-credentials', authenticateToken, profile.getApiCredentialsHandler);
router.put('/profile/api-credentials', authenticateToken, profile.updateApiCredentialsHandler);
router.delete('/profile/api-credentials', authenticateToken, profile.deleteApiCredentialsHandler);
router.post('/profile/api-credentials/verify', authenticateToken, profile.verifyXCredentialsHandler);
router.post('/profile/cookies', authenticateToken, profile.saveCookiesHandler);
router.get('/profile/cookies/status', authenticateToken, profile.getCookieStatusHandler);
router.delete('/profile/cookies', authenticateToken, profile.deleteCookiesHandler);

// ── Sesi login ───────────────────────────────────────────────────────────
router.get('/sessions', authenticateToken, sessions.getUserSessionsHandler);
router.delete('/sessions/:sessionId', authenticateToken, sessions.revokeSessionHandler);
router.delete('/sessions', authenticateToken, sessions.revokeOtherSessionsHandler);

// ── Sesi login (admin) ───────────────────────────────────────────────────
router.get('/admin/sessions/stats', adminOnly, sessions.getSessionStatsHandler);
router.post('/admin/sessions/cleanup', adminOnly, sessions.cleanupSessionsHandler);

// ── Data mentah ──────────────────────────────────────────────────────────
router.post('/raw-data/upload', authenticateToken, rawDataUpload.uploadRawDataHandler);
router.post('/raw-data/upload-csv', authenticateToken, rawDataUpload.upload.single('csvFile'), rawDataUpload.uploadCsvFileHandler);
router.post('/raw-data/upload-excel', authenticateToken, rawDataUpload.uploadExcel.single('excelFile'), rawDataUpload.uploadExcelFileHandler);
router.get('/raw-data/sessions', authenticateToken, rawDataSessions.getSessionsHandler);
router.get('/raw-data/session/:sessionId', authenticateToken, rawDataSessions.getSessionDataHandler);
router.get('/raw-data/view/:sessionId', authenticateToken, rawDataSessions.viewSessionDataHandler);
router.get('/raw-data/progress/:sessionId', authenticateToken, rawDataSessions.getUploadProgressHandler);
router.post('/raw-data/clean/:sessionId', authenticateToken, cleaning.cleanSessionHandler);
router.delete('/raw-data/session/:sessionId', authenticateToken, rawDataSessions.deleteSessionHandler);
router.put('/raw-data/item/:itemId', authenticateToken, rawDataSessions.updateRawDataItemHandler);
router.delete('/raw-data/item/:itemId', authenticateToken, rawDataSessions.deleteRawDataItemHandler);

// ── Pelabelan manual ─────────────────────────────────────────────────────
router.get('/raw-data/labeling/:sessionId', authenticateToken, labeling.getLabelingDataHandler);
router.post('/raw-data/labeling/:sessionId', authenticateToken, labeling.submitLabelsHandler);
router.post('/raw-data/labeling/:sessionId/reset', authenticateToken, labeling.resetLabelsHandler);
router.get('/raw-data/training-summary/:sessionId', authenticateToken, labeling.getTrainingSummaryHandler);
router.delete('/raw-data/labeling/:sessionId/:itemId', authenticateToken, labeling.removeLabelHandler);

// ── Pelabelan otomatis InSet ─────────────────────────────────────────────
router.post('/raw-data/auto-label/:sessionId', authenticateToken, inset.autoLabelHandler);
router.post('/raw-data/relabel/:sessionId', authenticateToken, inset.relabelHandler);
router.get('/raw-data/label-distribution/:sessionId', authenticateToken, inset.getLabelDistributionHandler);

// ── Analisis sentimen ────────────────────────────────────────────────────
router.post('/raw-data/analyze/:sessionId', authenticateToken, sentiment.analyzeSentimentHandler);
router.get('/raw-data/analyze/:sessionId/progress', authenticateToken, sentiment.getSentimentProgressHandler);
router.post('/raw-data/analyze-with-library', authenticateToken, sentiment.analyzeWithLibraryHandler);
router.get('/raw-data/library-progress/:progressKey', authenticateToken, sentiment.getLibraryAnalysisProgressHandler);
router.post('/raw-data/cancel-library-analysis/:progressKey', authenticateToken, sentiment.cancelLibraryAnalysisHandler);
router.get('/raw-data/results/:sessionId', authenticateToken, sentiment.getAnalysisResultsHandler);
router.get('/raw-data/export/:sessionId', authenticateToken, sentiment.exportResultsHandler);

// ── Pustaka kata, crawler, debug, dan log error ─────────────────────────
router.use('/word-libraries', authenticateToken, wordLibrariesRouter);
router.post('/debug/manual-log', authenticateToken, debug.manualLogHandler); // sebelum router khusus admin
router.use('/debug', adminOnly, debug.router);
router.use('/crawler/collections', authenticateToken, crawlerCollectionsRouter);
router.use('/crawler', authenticateToken, crawlerRouter);
router.use('/error-log', errorLogRouter); // publik: frontend melapor sebelum login

module.exports = router;
