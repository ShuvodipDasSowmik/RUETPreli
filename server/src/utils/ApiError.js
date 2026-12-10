// Throw from a controller to send { "error": message } with the given status.
class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

module.exports = ApiError;
