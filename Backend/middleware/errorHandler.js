const logger = require('../utils/logger');

function notFoundHandler(req, res) {
  res.status(404).json({ error: 'Not Found', message: 'The requested resource does not exist' });
}

/** Detail error hanya dikirim ke klien di luar produksi. Express mengenali handler ini dari keempat parameternya. */
function errorHandler(err, req, res, next) {
  logger.error('Unhandled error', {
    error: err.message, stack: err.stack, url: req.url, method: req.method, ip: req.ip
  });
  if (res.headersSent) return next(err);

  const status = err.status || 500;
  if (process.env.NODE_ENV === 'production') {
    return res.status(status).json({ error: 'Internal Server Error', message: 'An unexpected error occurred' });
  }
  res.status(status).json({ error: err.name || 'Error', message: err.message, stack: err.stack });
}

module.exports = { notFoundHandler, errorHandler };
