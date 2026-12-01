// Prints a fresh pair of keys for push notifications. Run once:  npm run vapid
// Put the three lines it prints into your .env file and into Render's Environment settings.
// Keep the private key secret (never commit it). If you change the keys later, everyone
// has to turn notifications on again.
const webpush = require("web-push");
const { publicKey, privateKey } = webpush.generateVAPIDKeys();
console.log("VAPID_PUBLIC_KEY=" + publicKey);
console.log("VAPID_PRIVATE_KEY=" + privateKey);
console.log("VAPID_SUBJECT=mailto:you@example.com   <- replace with your real email address");
