const sendError = require('../utils/sendError');

const notFound = (req, res) => sendError(res, 404, 'NOT_FOUND');

module.exports = notFound;
