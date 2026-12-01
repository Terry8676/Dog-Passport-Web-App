const express = require("express");
const pool = require("../db");
const { toId, parseCount } = require("../access");
const push = require("../push");
const { refillInfo, leftText } = require("../../public/refill");
const router = express.Router();

const STATUSES = ["given", "skipped", "unable"];

function notFound(res) {
  return res.status(404).json({ error: "Medication not found" });
}

// History for one medication (any member of its pet record). The newest entry carries
// can_undo: true when the caller may take it back (the owner anytime, or whoever logged it
// within the last hour).
router.get("/:id/logs", async (req, res) => {
  const medId = toId(req.params.id);
  if (!medId) return notFound(res);
  try {
    const access = await pool.query(
      `SELECT dm.role FROM medications m
       JOIN dog_members dm ON dm.dog_id = m.dog_id AND dm.user_id = $2
       WHERE m.id = $1`,
      [medId, req.user.id]
    );
    if (!access.rows.length) return notFound(res);
    const role = access.rows[0].role;
    const { rows } = await pool.query(
      `SELECT l.id, l.status, l.note, l.pills_used, l.logged_at, l.logged_by,
              (l.logged_at > now() - interval '1 hour') AS recent,
              u.display_name AS logged_by_name
       FROM med_logs l
       LEFT JOIN users u ON u.id = l.logged_by
       WHERE l.medication_id = $1
       ORDER BY l.logged_at DESC, l.id DESC
       LIMIT 50`,
      [medId]
    );
    res.json(
      rows.map(({ logged_by, recent, ...rest }, i) => ({
        ...rest,
        can_undo: i === 0 && (role === "owner" || (logged_by === req.user.id && recent)),
      }))
    );
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load logs" });
  }
});

// Sends the "dose logged" and "running low" notifications to everyone else on the care team.
function announceDose(user, med, status, used) {
  const who = user.name || "Someone";
  const verb = { given: "gave", skipped: "skipped", unable: "couldn't give" }[status];
  const jobs = [
    push.teamExcept(med.dog_id, user.id).then((ids) =>
      push.notifyUsers(ids, {
        title: `${med.pet_name}: ${med.name}`,
        body: `${who} ${verb} ${med.name} for ${med.pet_name}.`,
        tag: `dose-${med.id}`,
        url: "/",
      })
    ),
  ];
  // Warn once when this dose takes the bottle into "low", and again when it runs out.
  if (used > 0) {
    const before = refillInfo(med);
    const after = refillInfo({ ...med, pills_remaining: med.pills_remaining - used });
    if (after.tracked && ((after.low && !before.low) || (after.out && !before.out))) {
      jobs.push(
        push.teamExcept(med.dog_id, user.id).then((ids) =>
          push.notifyUsers(ids, {
            title: `${med.name} is ${after.out ? "out" : "running low"}`,
            body: after.out ? `${med.pet_name} has no ${med.name} left. Time to refill.` : `${med.pet_name}: ${leftText(after).toLowerCase()}. Time to refill soon.`,
            tag: `low-${med.id}`,
            url: "/",
          })
        )
      );
    }
  }
  Promise.all(jobs).catch((err) => console.error("Notification error:", err.message));
}

// Record given / skipped / unable (owner or sitter); subtracts pills when given
router.post("/:id/logs", async (req, res) => {
  const medId = toId(req.params.id);
  if (!medId) return notFound(res);
  const b = req.body || {};
  if (!STATUSES.includes(b.status)) {
    return res.status(400).json({ error: "Invalid status" });
  }
  const note = b.note ? String(b.note).trim().slice(0, 500) || null : null;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // FOR UPDATE locks this medication until we finish, so two people tapping
    // "Given" at the same moment can't both read the same pill count.
    const found = await client.query(
      `SELECT m.id, m.dog_id, m.name, m.schedule, m.pills_total, m.pills_per_dose, m.pills_remaining,
              (SELECT d.name FROM dogs d WHERE d.id = m.dog_id) AS pet_name
       FROM medications m
       JOIN dog_members dm ON dm.dog_id = m.dog_id AND dm.user_id = $2
       WHERE m.id = $1
       FOR UPDATE OF m`,
      [medId, req.user.id]
    );
    const med = found.rows[0];
    if (!med) {
      await client.query("ROLLBACK");
      return notFound(res);
    }

    let used = 0;
    if (b.status === "given" && med.pills_remaining !== null) {
      used = Math.min(med.pills_per_dose, med.pills_remaining);
      if (used > 0) {
        await client.query(
          "UPDATE medications SET pills_remaining = pills_remaining - $1 WHERE id = $2",
          [used, medId]
        );
      }
    }

    const log = await client.query(
      `INSERT INTO med_logs (medication_id, status, note, logged_by, pills_used)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, status, note, pills_used, logged_at`,
      [medId, b.status, note, req.user.id, used]
    );
    await client.query("COMMIT");

    // Tell the rest of the care team, without making this request wait for it.
    announceDose(req.user, med, b.status, used);

    res.status(201).json({
      ...log.rows[0],
      logged_by_name: req.user.name,
      pills_remaining: med.pills_remaining === null ? null : med.pills_remaining - used,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error(err);
    res.status(500).json({ error: "Could not save log" });
  } finally {
    client.release();
  }
});

// Start a new bottle (owner only): resets total and remaining
router.post("/:id/refill", async (req, res) => {
  const medId = toId(req.params.id);
  if (!medId) return notFound(res);
  const pills = parseCount((req.body || {}).pills, { min: 1, max: 10000 });
  if (pills === null || Number.isNaN(pills)) {
    return res.status(400).json({ error: "Enter how many pills are in the bottle" });
  }
  try {
    const who = await pool.query(
      `SELECT dm.role FROM medications m
       JOIN dog_members dm ON dm.dog_id = m.dog_id AND dm.user_id = $2
       WHERE m.id = $1`,
      [medId, req.user.id]
    );
    if (!who.rows[0]) return notFound(res);
    if (who.rows[0].role !== "owner") {
      return res.status(403).json({ error: "Only the owner can change the pill count" });
    }
    const { rows } = await pool.query(
      `UPDATE medications SET pills_total = $1, pills_remaining = $1
       WHERE id = $2
       RETURNING id, pills_total, pills_remaining`,
      [pills, medId]
    );
    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not update the bottle" });
  }
});

// Take back the most recent entry. Restores the pills it used (never above the bottle size).
router.delete("/:id/logs/:logId", async (req, res) => {
  const medId = toId(req.params.id);
  const logId = toId(req.params.logId);
  if (!medId || !logId) return notFound(res);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      `SELECT m.pills_total, m.pills_remaining, dm.role
       FROM medications m
       JOIN dog_members dm ON dm.dog_id = m.dog_id AND dm.user_id = $2
       WHERE m.id = $1
       FOR UPDATE OF m`,
      [medId, req.user.id]
    );
    const med = found.rows[0];
    if (!med) {
      await client.query("ROLLBACK");
      return notFound(res);
    }
    const latest = await client.query(
      `SELECT id, logged_by, pills_used, (logged_at > now() - interval '1 hour') AS recent
       FROM med_logs WHERE medication_id = $1
       ORDER BY logged_at DESC, id DESC LIMIT 1`,
      [medId]
    );
    const entry = latest.rows[0];
    if (!entry || entry.id !== logId) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Only the most recent entry can be undone" });
    }
    if (!(med.role === "owner" || (entry.logged_by === req.user.id && entry.recent))) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "You can only undo your own entry, within an hour of logging it" });
    }
    await client.query("DELETE FROM med_logs WHERE id = $1", [logId]);
    if (entry.pills_used > 0 && med.pills_remaining !== null) {
      await client.query(
        `UPDATE medications
         SET pills_remaining = LEAST(COALESCE(pills_total, pills_remaining + $1), pills_remaining + $1)
         WHERE id = $2`,
        [entry.pills_used, medId]
      );
    }
    await client.query("COMMIT");
    res.json({ ok: true });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error(err);
    res.status(500).json({ error: "Could not undo that entry" });
  } finally {
    client.release();
  }
});

// The caller's role for a medication's pet, or null.
async function medRole(medId, userId) {
  const { rows } = await pool.query(
    `SELECT dm.role FROM medications m
     JOIN dog_members dm ON dm.dog_id = m.dog_id AND dm.user_id = $2
     WHERE m.id = $1`,
    [medId, userId]
  );
  return rows[0] ? rows[0].role : null;
}

// Edit a medication's details (owner only). Pill counts change through "New bottle".
router.patch("/:id", async (req, res) => {
  const medId = toId(req.params.id);
  if (!medId) return notFound(res);
  try {
    const role = await medRole(medId, req.user.id);
    if (!role) return notFound(res);
    if (role !== "owner") return res.status(403).json({ error: "Only the owner can edit medications" });
    const b = req.body || {};
    const cur = (await pool.query("SELECT name, dose, schedule, pills_per_dose FROM medications WHERE id = $1", [medId])).rows[0];
    const name = b.name === undefined ? cur.name : String(b.name || "").trim();
    if (!name || name.length > 100) return res.status(400).json({ error: "Enter a medication name" });
    const text = (v, keep) => (v === undefined ? keep : v ? String(v).trim().slice(0, 100) || null : null);
    let perDose = b.pills_per_dose === undefined ? cur.pills_per_dose : parseCount(b.pills_per_dose, { min: 1, max: 100 });
    if (perDose === null) perDose = cur.pills_per_dose;
    if (Number.isNaN(perDose)) return res.status(400).json({ error: "Pills per dose must be a whole number from 1 to 100" });
    const { rows } = await pool.query(
      `UPDATE medications SET name = $2, dose = $3, schedule = $4, pills_per_dose = $5
       WHERE id = $1
       RETURNING id, dog_id, name, dose, schedule, pills_per_dose, pills_total, pills_remaining, created_at`,
      [medId, name, text(b.dose, cur.dose), text(b.schedule, cur.schedule), perDose]
    );
    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not save changes" });
  }
});

// Delete a medication and its history (owner only).
router.delete("/:id", async (req, res) => {
  const medId = toId(req.params.id);
  if (!medId) return notFound(res);
  try {
    const role = await medRole(medId, req.user.id);
    if (!role) return notFound(res);
    if (role !== "owner") return res.status(403).json({ error: "Only the owner can delete medications" });
    await pool.query("DELETE FROM medications WHERE id = $1", [medId]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not delete medication" });
  }
});

module.exports = router;
