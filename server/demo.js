// Demo data for presentations and graders. Only ever touches the three demo accounts below:
// it removes them (and, through cascades, their pets) and recreates them from scratch.
const bcrypt = require("bcryptjs");

const DEMO_PASSWORD = "PetPassport-demo";
const ACCOUNTS = {
  avery: { email: "demo.avery@example.com", name: "Avery Demo", owner: true, sitter: true },
  jordan: { email: "demo.jordan@example.com", name: "Jordan Demo", owner: true, sitter: false },
  sam: { email: "demo.sam@example.com", name: "Sam Demo", owner: false, sitter: true },
};

async function seedDemo(pool) {
  const emails = Object.values(ACCOUNTS).map((a) => a.email);
  await pool.query("DELETE FROM users WHERE email IN ($1, $2, $3)", emails);

  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const id = {};
  for (const [key, a] of Object.entries(ACCOUNTS)) {
    const { rows } = await pool.query(
      `INSERT INTO users (email, password_hash, display_name, is_owner, is_sitter, email_verified_at)
       VALUES ($1, $2, $3, $4, $5, now()) RETURNING id`,
      [a.email, hash, a.name, a.owner, a.sitter]
    );
    id[key] = rows[0].id;
  }

  async function pet(name, ownerKey, sitterKeys = []) {
    const { rows } = await pool.query("INSERT INTO dogs (name, owner_id) VALUES ($1, $2) RETURNING id", [name, id[ownerKey]]);
    const petId = rows[0].id;
    await pool.query("INSERT INTO dog_members (dog_id, user_id, role) VALUES ($1, $2, 'owner')", [petId, id[ownerKey]]);
    for (const k of sitterKeys) {
      await pool.query("INSERT INTO dog_members (dog_id, user_id, role) VALUES ($1, $2, 'sitter')", [petId, id[k]]);
    }
    return petId;
  }

  // entries: [status, hoursAgo, loggedByKey, optional note]
  async function med(petId, ownerKey, { name, dose, schedule, perDose = 1, total = null }, entries) {
    const used = entries.filter((e) => e[0] === "given").length * perDose;
    const remaining = total === null ? null : Math.max(total - used, 0);
    const { rows } = await pool.query(
      `INSERT INTO medications (dog_id, name, dose, schedule, pills_per_dose, pills_total, pills_remaining, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [petId, name, dose, schedule, perDose, total, remaining, id[ownerKey]]
    );
    for (const [status, hoursAgo, by, note] of entries) {
      await pool.query(
        `INSERT INTO med_logs (medication_id, status, note, logged_by, pills_used, logged_at)
         VALUES ($1, $2, $3, $4, $5, now() - ($6::int * interval '1 hour'))`,
        [rows[0].id, status, note || null, id[by], status === "given" && total !== null ? perDose : 0, hoursAgo]
      );
    }
  }

  // A run of daily doses, newest first.
  const daily = (days, by, startHoursAgo = 3, skipEvery = 0) =>
    Array.from({ length: days }, (_, i) => [skipEvery && (i + 1) % skipEvery === 0 ? "skipped" : "given", startHoursAgo + i * 24, by(i)]);
  const twiceDaily = (days, by) => Array.from({ length: days * 2 }, (_, i) => ["given", 2 + i * 12, by(i)]);
  const withNote = (entries, index, note) => { entries[index] = [...entries[index].slice(0, 3), note]; return entries; };

  const biscuit = await pet("Biscuit", "avery", ["sam"]);
  await med(biscuit, "avery", { name: "Apoquel", dose: "16 mg tablet", schedule: "8am daily", total: 30 }, withNote(daily(11, (i) => (i % 4 === 1 ? "sam" : "avery"), 3, 6), 1, "Hid it in a bit of cheese"));
  await med(biscuit, "avery", { name: "Carprofen", dose: "75 mg", schedule: "Morning and evening", total: 14 }, twiceDaily(6, (i) => (i % 5 === 2 ? "sam" : "avery")));

  const mochi = await pet("Mochi", "avery");
  await med(mochi, "avery", { name: "Methimazole", dose: "2.5 mg tablet", schedule: "Twice a day with food", total: 60 }, twiceDaily(9, () => "avery"));

  const juniper = await pet("Juniper", "jordan", ["avery"]);
  await med(juniper, "jordan", { name: "Meloxicam", dose: "0.2 ml by oral syringe", schedule: "Once a day" }, [
    ["given", 5, "jordan"], ["given", 29, "jordan"], ["unable", 53, "avery", "Wouldn't take it. Will try again tonight."], ["given", 77, "avery"],
  ]);
  await med(juniper, "jordan", { name: "Probiotic chew", dose: "1 chew", schedule: "With dinner", total: 20 }, daily(4, () => "jordan", 20));

  return { password: DEMO_PASSWORD, accounts: Object.fromEntries(Object.entries(ACCOUNTS).map(([k, a]) => [k, a.email])) };
}

module.exports = { seedDemo, DEMO_PASSWORD, DEMO_ACCOUNTS: ACCOUNTS };
