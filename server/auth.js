const jwt = require("jsonwebtoken");
const pool = require("./db");
const { isProd, isVerified } = require("./config");

const COOKIE = "token";
const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

const cookieOptions = () => ({ httpOnly: true, sameSite: "lax", secure: isProd(), path: "/" });

// The token carries only the user's id. Everything else is read fresh from the
// database on each request, so deleted users and changed roles take effect at once.
function startSession(res, userId) {
  const token = jwt.sign({ id: userId }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "7d" });
  res.cookie(COOKIE, token, { ...cookieOptions(), maxAge: SEVEN_DAYS });
}

function endSession(res) {
  res.clearCookie(COOKIE, cookieOptions());
}

const unauthorized = (res) => res.status(401).json({ error: "Please log in" });

// Returns the current user (read fresh from the database) or null.
async function loadUser(req) {
  const token = req.cookies && req.cookies[COOKIE];
  if (!token) return null;
  let id;
  try {
    id = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] }).id;
  } catch {
    return null;
  }
  const { rows } = await pool.query(
    "SELECT id, email, display_name, email_verified_at, is_owner, is_sitter FROM users WHERE id = $1",
    [id]
  );
  const u = rows[0];
  if (!u) return null;
  return {
    id: u.id,
    email: u.email,
    name: u.display_name,
    verified: isVerified(u.email_verified_at),
    isOwner: u.is_owner,
    isSitter: u.is_sitter,
  };
}

// Logged in (email may still be unconfirmed).
async function requireUser(req, res, next) {
  const user = await loadUser(req);
  if (!user) return unauthorized(res);
  req.user = user;
  next();
}

// Logged in AND email confirmed. Everything that touches dogs sits behind this.
async function requireVerified(req, res, next) {
  const user = await loadUser(req);
  if (!user) return unauthorized(res);
  if (!user.verified) {
    return res.status(403).json({ error: "Please confirm your email first", code: "email_unverified" });
  }
  req.user = user;
  next();
}

module.exports = { startSession, endSession, requireUser, requireVerified };
