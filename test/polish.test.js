const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setupApp, agent } = require("./helpers/setup");
const { generatePassword, resetPassword, findAccount } = require("../server/admin");
const { seedDemo, DEMO_PASSWORD, DEMO_ACCOUNTS } = require("../server/demo");

let ctx;
before(async () => { ctx = await setupApp(); });
after(() => ctx.close());

async function signedUp(email, name = "Test Person") {
  const a = agent(ctx.base);
  const res = await a.post("/api/auth/signup", { email, name, password: "original password", is_owner: true });
  assert.equal(res.status, 201);
  await ctx.pool.query("UPDATE users SET email_verified_at = now() WHERE email = $1", [email]);
  return a;
}

describe("admin password reset", () => {
  it("generates readable passwords that pass the sign-up rules", () => {
    const seen = new Set();
    for (let i = 0; i < 50; i++) {
      const p = generatePassword();
      assert.match(p, /^[abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789]{14}$/);
      seen.add(p);
    }
    assert.equal(seen.size, 50);
  });

  it("changes the password so the old one stops working and the new one logs in", async () => {
    await signedUp("locked.out@example.com");
    const account = await resetPassword(ctx.pool, "  Locked.Out@Example.com ", "brand new password");
    assert.equal(account.email, "locked.out@example.com");
    const a = agent(ctx.base);
    assert.equal((await a.post("/api/auth/login", { email: "locked.out@example.com", password: "original password" })).status, 401);
    assert.equal((await a.post("/api/auth/login", { email: "locked.out@example.com", password: "brand new password" })).status, 200);
  });

  it("only touches the one account", async () => {
    await signedUp("bystander@example.com");
    await resetPassword(ctx.pool, "locked.out@example.com", "another new password");
    const b = agent(ctx.base);
    assert.equal((await b.post("/api/auth/login", { email: "bystander@example.com", password: "original password" })).status, 200);
  });

  it("returns null for an unknown email and refuses a password that is too short or too long", async () => {
    assert.equal(await resetPassword(ctx.pool, "nobody@example.com", "long enough password"), null);
    assert.equal(await findAccount(ctx.pool, "nobody@example.com"), null);
    await assert.rejects(() => resetPassword(ctx.pool, "locked.out@example.com", "short"), /8 to 72/);
    await assert.rejects(() => resetPassword(ctx.pool, "locked.out@example.com", "x".repeat(73)), /8 to 72/);
  });
});

describe("dose notes", () => {
  let owner, medId;
  before(async () => {
    owner = await signedUp("notes.owner@example.com", "Notes Owner");
    const pet = (await owner.post("/api/dogs", { name: "Pepper" })).body;
    medId = (await owner.post(`/api/dogs/${pet.id}/meds`, { name: "Pimobendan", pills_total: 30, pills_per_dose: 1 })).body.id;
  });

  it("saves a trimmed note and shows it in the history", async () => {
    const res = await owner.post(`/api/meds/${medId}/logs`, { status: "given", note: "  with food  " });
    assert.equal(res.status, 201);
    assert.equal(res.body.note, "with food");
    const logs = (await owner.get(`/api/meds/${medId}/logs`)).body;
    assert.equal(logs[0].note, "with food");
  });

  it("works without a note and treats a blank note as none", async () => {
    const none = await owner.post(`/api/meds/${medId}/logs`, { status: "skipped" });
    const blank = await owner.post(`/api/meds/${medId}/logs`, { status: "skipped", note: "   " });
    assert.equal(none.body.note, null);
    assert.equal(blank.body.note, null);
  });

  it("caps a very long note at 500 characters", async () => {
    const res = await owner.post(`/api/meds/${medId}/logs`, { status: "unable", note: "a".repeat(900) });
    assert.equal(res.body.note.length, 500);
  });

  it("stores markup as plain text (the page only ever shows it as text)", async () => {
    const res = await owner.post(`/api/meds/${medId}/logs`, { status: "given", note: "<img src=x onerror=alert(1)>" });
    assert.equal(res.body.note, "<img src=x onerror=alert(1)>");
  });
});

describe("demo data has notes", () => {
  it("includes a couple of example notes", async () => {
    await seedDemo(ctx.pool);
    const { rows } = await ctx.pool.query(
      "SELECT count(*)::int AS n FROM med_logs l JOIN medications m ON m.id = l.medication_id WHERE l.note IS NOT NULL AND m.created_by IN (SELECT id FROM users WHERE email LIKE 'demo.%@example.com')"
    );
    assert.ok(rows[0].n >= 2);
    assert.ok(DEMO_ACCOUNTS.avery && DEMO_PASSWORD);
  });
});
