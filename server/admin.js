// Helpers for maintenance scripts (not used by the web app itself).
const bcrypt = require("bcryptjs");
const crypto = require("node:crypto");

// 14 characters, no look-alikes (0/O, 1/l/I), easy to read out loud or type.
const ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generatePassword(length = 14) {
  let out = "";
  for (let i = 0; i < length; i++) out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return out;
}

function normalizeEmail(email) {
  return String(email ?? "").trim().toLowerCase();
}

async function findAccount(pool, email) {
  const { rows } = await pool.query("SELECT id, email, display_name FROM users WHERE email = $1", [normalizeEmail(email)]);
  return rows[0] || null;
}

// Sets a new password for one account. Returns the account, or null if the email is unknown.
// Same rules and hashing as sign-up (8 to 72 characters, bcrypt cost 10).
async function resetPassword(pool, email, password) {
  if (typeof password !== "string" || password.length < 8 || password.length > 72) {
    throw new Error("The password must be 8 to 72 characters long.");
  }
  const account = await findAccount(pool, email);
  if (!account) return null;
  const hash = await bcrypt.hash(password, 10);
  await pool.query("UPDATE users SET password_hash = $1 WHERE id = $2", [hash, account.id]);
  return account;
}

module.exports = { generatePassword, normalizeEmail, findAccount, resetPassword };
