// Single place that shapes every error response. Adjust to match the spec's error format.
const sendError = (res, status, message, details) => {
  const body = { error: message };
  if (details !== undefined) body.details = details;
  return res.status(status).json(body);
};

module.exports = sendError;
