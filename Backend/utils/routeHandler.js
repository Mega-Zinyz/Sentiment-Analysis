/** Bungkus handler Express: error yang tidak tertangani dicatat dan dijawab 500 dengan `message`. */
const routeHandler = (message, handler) => async (req, res) => {
  try {
    await handler(req, res);
  } catch (error) {
    console.error(`❌ ${message}:`, error);
    if (!res.headersSent) res.status(500).json({ success: false, error: message, message, details: error.message });
  }
};

module.exports = { routeHandler };
