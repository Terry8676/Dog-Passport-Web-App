const express = require("express");
const pool = require("../db");
const push = require("../push");
const router = express.Router();

const body = (req) => (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {});
const MAX_DEVICES = 10;

// Lets the Settings screen know whether notifications are set up on this server.
router.get("/config", (req, res) => res.json({ enabled: push.enabled(), public_key: push.enabled() ? push.publicKey() : null }));

// Is this device already signed up for the logged-in person?
router.post("/status", async (req, res) => {
  const endpoint = body(req).endpoint;
  if (typeof endpoint !== "string" || endpoint.length > 2048) return res.json({ subscribed: false });
  const { rows } = await pool.query("SELECT 1 FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2", [endpoint, req.user.id]);
  res.json({ subscribed: rows.length > 0 });
});

router.post("/subscribe", async (req, res) => {
  if (!push.enabled()) return res.status(503).json({ error: "Notifications aren't set up on this server yet" });
  const b = body(req);
  const s = body({ body: b.subscription });
  const keys = body({ body: s.keys });
  const ok = (v, max) => typeof v === "string" && v.length > 0 && v.length <= max;
  if (!ok(s.endpoint, 2048) || !/^https:\/\//.test(s.endpoint) || !ok(keys.p256dh, 200) || !ok(keys.auth, 100)) {
    return res.status(400).json({ error: "That doesn't look like a valid notification subscription" });
  }
  try {
    // A device belongs to whoever is logged in on it now.
    await pool.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, $2, $3, $4)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
      [req.user.id, s.endpoint, keys.p256dh, keys.auth]
    );
    // Keep only the newest few devices per person.
    await pool.query(
      `DELETE FROM push_subscriptions WHERE user_id = $1 AND id NOT IN
         (SELECT id FROM push_subscriptions WHERE user_id = $1 ORDER BY id DESC LIMIT $2)`,
      [req.user.id, MAX_DEVICES]
    );
    res.status(201).json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not turn on notifications" });
  }
});

router.post("/unsubscribe", async (req, res) => {
  const endpoint = body(req).endpoint;
  if (typeof endpoint === "string" && endpoint.length <= 2048) {
    await pool.query("DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2", [endpoint, req.user.id]);
  }
  res.json({ ok: true });
});

// Sends a test notification to the logged-in person's own devices.
router.post("/test", async (req, res) => {
  if (!push.enabled()) return res.status(503).json({ error: "Notifications aren't set up on this server yet" });
  const result = await push.notifyUsers([req.user.id], {
    title: "Test notification",
    body: "Notifications are working on this device.",
    tag: "test",
    url: "/",
  });
  res.json(result);
});

module.exports = router;
