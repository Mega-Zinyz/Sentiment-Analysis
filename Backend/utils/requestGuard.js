const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function withRetry(operation, options = {}) {
  const {
    retries = 2,
    baseDelayMs = 1000,
    factor = 2,
    shouldRetry = () => true,
    logger = console,
    operationName = 'operation'
  } = options;

  let lastError;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      const shouldContinue = attempt < retries && shouldRetry(error, attempt + 1);
      if (!shouldContinue) {
        throw error;
      }

      const delay = baseDelayMs * Math.pow(factor, attempt);
      logger.warn?.(`${operationName} failed (attempt ${attempt + 1}/${retries + 1}), retrying in ${delay}ms`, error.message || error);
      await wait(delay);
    }
  }

  throw lastError;
}

module.exports = { withRetry };
