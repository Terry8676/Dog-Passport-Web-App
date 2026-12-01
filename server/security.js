const rateLimit = require("express-rate-limit");
const { isTest } = require("./config");

// Per-IP limiter. Skipped under test unless force is set.
function limiter({ windowMs, limit, message, skipSuccessfulRequests = false, force = false }) {
  return rateLimit({
    windowMs,
    limit,
    skipSuccessfulRequests,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: () => isTest() && !force,
    message: { error: message },
  });
}

const MIN = 60 * 1000;
const limits = {
  api: limiter({ windowMs: 15 * MIN, limit: 1000, message: "Too many requests. Please slow down." }),
  login: limiter({ windowMs: 15 * MIN, limit: 10, skipSuccessfulRequests: true, message: "Too many login attempts. Try again in a few minutes." }),
  signup: limiter({ windowMs: 60 * MIN, limit: 15, message: "Too many sign-ups from this network. Try again later." }),
  verify: limiter({ windowMs: 15 * MIN, limit: 30, message: "Too many attempts. Try again in a few minutes." }),
  resend: limiter({ windowMs: 60 * MIN, limit: 10, message: "Too many emails requested. Try again later." }),
  password: limiter({ windowMs: 15 * MIN, limit: 10, skipSuccessfulRequests: true, message: "Too many attempts. Try again in a few minutes." }),
  push: limiter({ windowMs: 60 * MIN, limit: 60, message: "Too many notification changes. Try again later." }),
  feedback: limiter({ windowMs: 60 * MIN, limit: 10, message: "Thanks! You've sent a lot of feedback. Please try again later." }),
  redeem: limiter({ windowMs: 15 * MIN, limit: 20, message: "Too many code attempts. Try again in a few minutes." }),
};

// Browsers always send an Origin header on cross-site POST/DELETE/PATCH.
// If it names a different site than the one serving this app, refuse.
function sameOrigin(req, res, next) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  const origin = req.get("origin");
  if (origin) {
    let host = null;
    try { host = new URL(origin).host; } catch {}
    if (host !== req.get("host")) return res.status(403).json({ error: "Request blocked" });
  }
  next();
}

module.exports = { limiter, limits, sameOrigin };
