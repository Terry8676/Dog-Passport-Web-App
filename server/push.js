// Web push notifications. Dormant (and harmless) until the three VAPID settings exist.
const webpush = require("web-push");
const pool = require("./db");
const { appUrl } = require("./config");

const publicKey = () => process.env.VAPID_PUBLIC_KEY || "";
const enabled = () => Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);

let configured = false;
// Tests swap this out so nothing is ever sent for real.
let send = (subscription, payload) => {
  if (!configured) {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || appUrl(), process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
    configured = true;
  }
  return webpush.sendNotification(subscription, payload, { TTL: 60 * 60 * 12, urgency: "high" });
};
const setSender = (fn) => { send = fn; };

// Sends one notification to every device of the given people. Never throws and never makes
// the caller wait: a failed notification must not break logging a dose.
async function notifyUsers(userIds, message) {
  if (!enabled() || !userIds.length) return { sent: 0, removed: 0 };
  let sent = 0;
  let removed = 0;
  try {
    const { rows } = await pool.query(
      "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ANY($1::int[])",
      [userIds]
    );
    const payload = JSON.stringify({
      title: String(message.title).slice(0, 80),
      body: String(message.body).slice(0, 200),
      tag: message.tag,
      url: message.url || "/",
    });
    await Promise.all(
      rows.map(async (row) => {
        try {
          await send({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, payload);
          sent++;
        } catch (err) {
          // 404/410 mean the person removed the permission or the device is gone for good.
          if (err && (err.statusCode === 404 || err.statusCode === 410)) {
            await pool.query("DELETE FROM push_subscriptions WHERE id = $1", [row.id]).catch(() => {});
            removed++;
          } else {
            console.error("Push failed:", err && (err.statusCode || err.message));
          }
        }
      })
    );
  } catch (err) {
    console.error("Push error:", err.message);
  }
  return { sent, removed };
}

// Everyone on a pet's care team except the person who just did something.
async function teamExcept(dogId, userId) {
  const { rows } = await pool.query("SELECT user_id FROM dog_members WHERE dog_id = $1 AND user_id <> $2", [dogId, userId]);
  return rows.map((r) => r.user_id);
}

module.exports = { enabled, publicKey, notifyUsers, teamExcept, setSender };
