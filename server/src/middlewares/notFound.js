const sendError = require('../utils/sendError');

const notFound = (req, res) => sendError(res, 404, 'Not found');

module.exports = notFound;
