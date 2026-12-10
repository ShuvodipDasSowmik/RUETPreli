const ApiError = require('../utils/ApiError');
const sendError = require('../utils/sendError');

// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
  if (err instanceof ApiError) {
    return sendError(res, err.status, err.message, err.details);
  }
  if (err.type === 'entity.parse.failed') {
    return sendError(res, 400, 'Invalid JSON body');
  }
  if (err.type === 'entity.too.large') {
    return sendError(res, 413, 'Payload too large');
  }
  console.error(err);
  return sendError(res, 500, 'Internal server error');
};

module.exports = errorHandler;
