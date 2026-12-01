// Environment helpers. Functions (not constants) so tests can set NODE_ENV late.
const isProd = () => process.env.NODE_ENV === "production";
const isTest = () => process.env.NODE_ENV === "test";

// Email confirmation is on unless REQUIRE_EMAIL_VERIFICATION=false (handy while testing
// without an email provider). Read at call time so it can be flipped in tests.
const requireVerification = () => process.env.REQUIRE_EMAIL_VERIFICATION !== "false";

// With confirmation switched off nobody is blocked; with it on, only confirmed accounts are.
const isVerified = (verifiedAt) => !requireVerification() || Boolean(verifiedAt);

// Base address used in emailed links. Taken from configuration, never from the
// request's Host header, so a forged header can't poison verification links.
const appUrl = () =>
  (process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, "");

// Called once at startup. Refuses to run with a missing or weak secret.
function checkConfig() {
  const problems = [];
  if ((process.env.JWT_SECRET || "").length < 32) {
    problems.push("JWT_SECRET must be set to a random string of at least 32 characters");
  }
  if (!process.env.DATABASE_URL) problems.push("DATABASE_URL is not set");
  if (isProd() && !/^https:\/\//.test(process.env.APP_URL || "")) {
    problems.push("APP_URL must be your site's https:// address (it is used in emailed links)");
  }
  if (problems.length) {
    console.error("Cannot start:\n - " + problems.join("\n - "));
    process.exit(1);
  }
  if (isProd() && !(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY)) {
    console.warn("NOTE: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are not set, so push notifications are switched off.");
  }
  if (!requireVerification()) {
    console.warn("NOTE: REQUIRE_EMAIL_VERIFICATION=false. New accounts are confirmed automatically and no email is sent.");
  } else if (isProd() && !process.env.RESEND_API_KEY && !process.env.BREVO_API_KEY) {
    console.warn("WARNING: no email provider configured (RESEND_API_KEY or BREVO_API_KEY). Signups cannot be verified.");
  }
}

module.exports = { isProd, isTest, appUrl, checkConfig, requireVerification, isVerified };
