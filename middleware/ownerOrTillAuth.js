// For routes both the admin panel and the till's own page call - saving or
// undoing a manual match. The panel carries the owner's JWT; the till page goes
// through the companion, which carries the shared key.
//
// Chosen by which credential is presented, not by trying both: a bad token
// should be refused as a bad token, not quietly retried as a bad key.
const protect = require("./authMiddleware");
const tallyAuth = require("./tallyAuthMiddleware");

module.exports = function ownerOrTillAuth(req, res, next) {
  return req.headers.authorization ? protect(req, res, next) : tallyAuth(req, res, next);
};
