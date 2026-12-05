"use strict";

// Error contract for everything under /api/factory (plan 5.6):
//   { message: "<English, for logs>", code: "LOT_ALREADY_HELD", details?: {...} }
// The UI translates `code`; it never shows `message` to a worker. The older
// controllers return the raw error object, which leaks internals - this must not.

class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message || code);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// Express 4 does not catch rejected promises; without this an async handler that
// throws would hang the request. The Promise constructor turns a synchronous throw
// into a rejection too, which `Promise.resolve(fn())` would let escape.
const asyncHandler = (fn) => (req, res, next) =>
  new Promise((resolve) => resolve(fn(req, res, next))).catch(next);

// Express decides the status from res.statusCode, which is 200 unless someone set
// it first (the quirk in middleware/errorMiddleware.js). Here the status comes from
// the error itself, so a forgotten res.status() can never turn a 409 into a 500.
// eslint-disable-next-line no-unused-vars
function factoryErrorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  if (err instanceof HttpError) {
    const body = { message: err.message, code: err.code };
    if (err.details !== undefined) body.details = err.details;
    return res.status(err.status).json(body);
  }

  // Malformed JSON and other client errors raised by Express/body-parser.
  if (Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ message: "Bad request", code: "BAD_REQUEST" });
  }

  // Anything else is ours: log it for us, tell the caller nothing about it.
  console.error("Factory API error:", err);
  return res.status(500).json({ message: "Server error", code: "SERVER_ERROR" });
}

module.exports = { HttpError, asyncHandler, factoryErrorHandler };
