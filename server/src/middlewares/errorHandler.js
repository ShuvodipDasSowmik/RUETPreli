const ApiError = require('../utils/ApiError');
const sendError = require('../utils/sendError');

// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
  if (err instanceof ApiError) return sendError(res, err.status, err.message);
  if (err.type === 'entity.parse.failed') return sendError(res, 400, 'MALFORMED_JSON');
  if (err.type === 'entity.too.large') return sendError(res, 413, 'PAYLOAD_TOO_LARGE');
  console.error(err);
  return sendError(res, 500, 'INTERNAL_ERROR');
};

module.exports = errorHandler;
