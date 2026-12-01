const crypto = require("crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const pool = require("../db");
const { appUrl, requireVerification, isVerified } = require("../config");
const { startSession, endSession, requireUser } = require("../auth");
const { sendMail, verificationEmail } = require("../mail");
const { limits } = require("../security");

const router = express.Router();

const COOLDOWN_SECONDS = 60;
// Compared against when an email isn't registered, so login takes the same time either way.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
const body = (req) => (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {});
const cleanName = (v) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
const validEmail = (e) => e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

const profile = (u) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  verified: u.verified,
  is_owner: u.isOwner,
  is_sitter: u.isSitter,
});

// Creates a fresh single-use token and emails it. At most one email per minute per account.
// Returns "sent", "cooldown" or "failed".
async function issueVerification(user) {
  const token = crypto.randomBytes(32).toString("hex");
  const { rows } = await pool.query(
    `UPDATE users
     SET verify_token_hash = $2, verify_expires_at = now() + interval '24 hours', verify_sent_at = now()
     WHERE id = $1 AND email_verified_at IS NULL
       AND (verify_sent_at IS NULL OR verify_sent_at < now() - make_interval(secs => $3))
     RETURNING id`,
    [user.id, sha256(token), COOLDOWN_SECONDS]
  );
  if (!rows[0]) return "cooldown";
  try {
    await sendMail({ to: user.email, ...verificationEmail(user.name, `${appUrl()}/?verify=${token}`) });
    return "sent";
  } catch (err) {
    console.error("Could not send verification email:", err.message);
    // Let them retry right away instead of waiting out the cooldown.
    await pool.query("UPDATE users SET verify_sent_at = NULL WHERE id = $1", [user.id]);
    return "failed";
  }
}

// Lets the sign-up page know whether to mention the confirmation email.
router.get("/config", (req, res) => {
  const out = { verification_required: requireVerification() };
  // Optional link to a longer survey (for example a Google Form), set by the site owner.
  const form = (process.env.FEEDBACK_FORM_URL || "").trim();
  if (/^https:\/\/[^\s"'<>]+$/.test(form) && form.length <= 500) out.feedback_form_url = form;
  res.json(out);
});

router.post("/signup", limits.signup, async (req, res) => {
  const b = body(req);
  const email = String(b.email ?? "").trim().toLowerCase();
  const name = cleanName(b.name);
  const password = typeof b.password === "string" ? b.password : "";
  const isOwner = b.is_owner === true;
  const isSitter = b.is_sitter === true;

  if (!validEmail(email)) return res.status(400).json({ error: "Enter a valid email" });
  if (!name || name.length > 40) return res.status(400).json({ error: "Enter your name (40 characters max)" });
  if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters" });
  if (password.length > 72) return res.status(400).json({ error: "Password must be 72 characters or fewer" });
  if (!isOwner && !isSitter) return res.status(400).json({ error: "Choose how you will use the app" });

  // With confirmation switched off, the account is confirmed on the spot (and stays so if the
  // switch is turned on later).
  const needsEmail = requireVerification();
  let id;
  try {
    const passwordHash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO users (email, password_hash, display_name, is_owner, is_sitter, email_verified_at)
       VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::boolean THEN NULL ELSE now() END) RETURNING id`,
      [email, passwordHash, name, isOwner, isSitter, needsEmail]
    );
    id = rows[0].id;
  } catch (err) {
    if (err.code === "23505") return res.status(409).json({ error: "That email is already registered" });
    throw err;
  }

  const user = { id, email, name, verified: !needsEmail, isOwner, isSitter };
  const result = needsEmail ? await issueVerification(user) : "skipped";
  startSession(res, id);
  res.status(201).json({ ...profile(user), email_sent: result === "sent" });
});

router.post("/login", limits.login, async (req, res) => {
  const b = body(req);
  const email = String(b.email ?? "").trim().toLowerCase();
  const password = typeof b.password === "string" ? b.password : "";
  if (!email || !password) return res.status(400).json({ error: "Email and password are required" });

  const { rows } = await pool.query(
    `SELECT id, email, display_name, password_hash, email_verified_at, is_owner, is_sitter
     FROM users WHERE email = $1`,
    [email]
  );
  const u = rows[0];
  const ok = await bcrypt.compare(password.slice(0, 200), u ? u.password_hash : DUMMY_HASH);
  if (!u || !ok) return res.status(401).json({ error: "Wrong email or password" });

  startSession(res, u.id);
  res.json(profile({ id: u.id, email: u.email, name: u.display_name, verified: isVerified(u.email_verified_at), isOwner: u.is_owner, isSitter: u.is_sitter }));
});

// Change your own password. Needs the current one, so a borrowed, still-logged-in browser
// can't quietly lock the owner out of their account.
router.patch("/password", limits.password, requireUser, async (req, res) => {
  const b = body(req);
  const current = typeof b.current === "string" ? b.current : "";
  const next = typeof b.next === "string" ? b.next : "";
  if (!current) return res.status(400).json({ error: "Enter your current password" });
  if (next.length < 8) return res.status(400).json({ error: "The new password must be at least 8 characters" });
  if (next.length > 72) return res.status(400).json({ error: "The new password must be 72 characters or fewer" });
  if (next === current) return res.status(400).json({ error: "Choose a password you haven't been using" });
  try {
    const { rows } = await pool.query("SELECT password_hash FROM users WHERE id = $1", [req.user.id]);
    const ok = rows[0] && (await bcrypt.compare(current.slice(0, 200), rows[0].password_hash));
    if (!ok) return res.status(400).json({ error: "Your current password isn't right" });
    await pool.query("UPDATE users SET password_hash = $1 WHERE id = $2", [await bcrypt.hash(next, 10), req.user.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not change the password" });
  }
});

router.post("/logout", (req, res) => {
  endSession(res);
  res.json({ ok: true });
});

// Works with or without a session: the emailed link is the proof.
router.post("/verify", limits.verify, async (req, res) => {
  const token = body(req).token;
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) {
    return res.status(400).json({ error: "This link is invalid or has expired. Request a new one." });
  }
  const { rows } = await pool.query(
    `UPDATE users
     SET email_verified_at = now(), verify_token_hash = NULL, verify_expires_at = NULL
     WHERE verify_token_hash = $1 AND verify_expires_at > now()
     RETURNING id`,
    [sha256(token)]
  );
  if (!rows[0]) return res.status(400).json({ error: "This link is invalid or has expired. Request a new one." });
  res.json({ ok: true });
});

router.post("/resend", limits.resend, requireUser, async (req, res) => {
  if (req.user.verified) return res.json({ ok: true, already_verified: true });
  const result = await issueVerification(req.user);
  if (result === "failed") {
    return res.status(502).json({ error: "We couldn't send the email right now. Please try again in a minute." });
  }
  if (result === "cooldown") {
    const { rows } = await pool.query(
      `SELECT GREATEST(1, CEIL(EXTRACT(EPOCH FROM (verify_sent_at + make_interval(secs => $2) - now()))))::int AS wait
       FROM users WHERE id = $1`,
      [req.user.id, COOLDOWN_SECONDS]
    );
    const wait = rows[0] ? rows[0].wait : COOLDOWN_SECONDS;
    res.set("Retry-After", String(wait));
    return res.status(429).json({ error: `Please wait ${wait} seconds before requesting another email.`, retry_after: wait });
  }
  res.json({ ok: true });
});

router.get("/me", requireUser, (req, res) => res.json(profile(req.user)));

router.patch("/me", requireUser, async (req, res) => {
  const b = body(req);
  const name = b.name === undefined ? req.user.name : cleanName(b.name);
  const isOwner = b.is_owner === undefined ? req.user.isOwner : b.is_owner === true;
  const isSitter = b.is_sitter === undefined ? req.user.isSitter : b.is_sitter === true;
  if (!name || name.length > 40) return res.status(400).json({ error: "Enter your name (40 characters max)" });
  if (!isOwner && !isSitter) return res.status(400).json({ error: "Keep at least one role selected" });
  await pool.query("UPDATE users SET display_name = $2, is_owner = $3, is_sitter = $4 WHERE id = $1", [req.user.id, name, isOwner, isSitter]);
  res.json(profile({ ...req.user, name, isOwner, isSitter }));
});

module.exports = router;
