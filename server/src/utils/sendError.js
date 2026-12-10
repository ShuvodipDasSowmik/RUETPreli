// Error body format from the spec (§8.4): { "error": "<CODE>" }.
const sendError = (res, status, code) => res.status(status).json({ error: code });

module.exports = sendError;
