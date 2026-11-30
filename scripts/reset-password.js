// Usage:
//   npm run reset-password -- someone@example.com             (checks the account, changes nothing)
//   npm run reset-password -- someone@example.com --confirm   (sets a new random password and prints it)
//   npm run reset-password -- someone@example.com --confirm --password "a new password"
//
// For when someone is locked out and there is no email reset yet. It changes one account in
// the database that DATABASE_URL points to. Give the new password to the person privately.
require("dotenv").config();

const { generatePassword, normalizeEmail } = require("../server/admin");

async function main() {
  const args = process.argv.slice(2);
  const email = normalizeEmail(args.find((a) => !a.startsWith("--") && a.includes("@")));
  if (!email) {
    console.error('Tell me which account, for example:\n  npm run reset-password -- someone@example.com');
    process.exit(1);
  }
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set. Add it to your .env file first.");
    process.exit(1);
  }
  const host = new URL(process.env.DATABASE_URL).host;
  const pwIndex = args.indexOf("--password");
  const chosen = pwIndex >= 0 ? args[pwIndex + 1] : null;
  if (pwIndex >= 0 && !chosen) {
    console.error("--password needs a value, for example:  --password \"a new password\"");
    process.exit(1);
  }

  const pool = require("../server/db");
  const { findAccount, resetPassword } = require("../server/admin");
  try {
    const account = await findAccount(pool, email);
    if (!account) {
      console.error(`No account with the email ${email} in the database at ${host}.`);
      process.exit(1);
    }
    if (!args.includes("--confirm")) {
      console.log(`Found ${account.display_name} <${account.email}> in the database at:\n  ${host}\n`);
      console.log("Nothing was changed. To set a new password, run the same command with --confirm added.");
      return;
    }
    const password = chosen || generatePassword();
    await resetPassword(pool, email, password);
    console.log(`Password changed for ${account.display_name} <${account.email}> in ${host}.\n`);
    if (!chosen) console.log(`New password (shown once): ${password}\n`);
    console.log("Any browser that is already logged in stays logged in until that login expires (up to 7 days).");
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Could not reset the password:", err.message);
  process.exit(1);
});
