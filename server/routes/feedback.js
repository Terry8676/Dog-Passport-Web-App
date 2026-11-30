const express = require("express");
const pool = require("../db");
const router = express.Router();

const KINDS = ["bug", "idea", "praise", "other"];
const MAX_LENGTH = 2000;
const DAILY_CAP = 20;

// Anyone who is logged in can leave feedback. It is stored for the app's owner to read in the database.
router.post("/", async (req, res) => {
  const b = req.body && typeof req.body === "object" ? req.body : {};
  const kind = KINDS.includes(b.kind) ? b.kind : "other";
  const message = typeof b.message === "string" ? b.message.trim() : "";
  if (!message) return res.status(400).json({ error: "Write a few words first" });
  if (message.length > MAX_LENGTH) return res.status(400).json({ error: `Please keep it under ${MAX_LENGTH} characters` });
  try {
    const recent = await pool.query(
      "SELECT count(*)::int AS n FROM feedback WHERE user_id = $1 AND created_at > now() - interval '24 hours'",
      [req.user.id]
    );
    if (recent.rows[0].n >= DAILY_CAP) {
      return res.status(429).json({ error: "You've sent a lot of feedback today. Thank you! Please try again tomorrow." });
    }
    await pool.query("INSERT INTO feedback (user_id, kind, message) VALUES ($1, $2, $3)", [req.user.id, kind, message]);
    res.status(201).json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not send your feedback" });
  }
});

module.exports = router;
