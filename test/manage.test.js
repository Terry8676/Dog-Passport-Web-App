const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setupApp, agent } = require("./helpers/setup");

let ctx;
before(async () => { ctx = await setupApp(); });
after(() => ctx.close());

let n = 0;
async function user(name, extra = {}) {
  const a = agent(ctx.base);
  const r = await a.post("/api/auth/signup", { email: `m${++n}@example.com`, name, password: "correct horse", is_owner: true, is_sitter: true, ...extra });
  assert.equal(r.status, 201);
  // Confirm directly so these tests don't depend on the email flow.
  await ctx.pool.query("UPDATE users SET email_verified_at = now() WHERE id = $1", [r.body.id]);
  return { a, id: r.body.id };
}

// owner + sitter + stranger, one pet, one tracked medication
async function setup() {
  const owner = await user("Olive Owner");
  const sitter = await user("Sam Sitter");
  const stranger = await user("Eve Stranger");
  const pet = (await owner.a.post("/api/dogs", { name: "Rex" })).body;
  const med = (await owner.a.post(`/api/dogs/${pet.id}/meds`, { name: "Apoquel", dose: "16 mg", schedule: "8am", pills_per_dose: 2, pills_total: 10 })).body;
  const invite = (await owner.a.post(`/api/dogs/${pet.id}/invites`)).body;
  assert.equal((await sitter.a.post("/api/invites/redeem", { code: invite.code })).status, 200);
  return { owner, sitter, stranger, pet, med };
}

describe("pets: rename and delete", () => {
  it("the owner can rename; a sitter and a stranger cannot", async () => {
    const { owner, sitter, stranger, pet } = await setup();
    const ok = await owner.a.patch(`/api/dogs/${pet.id}`, { name: "  Rexy  " });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.name, "Rexy");
    assert.equal((await owner.a.get("/api/dogs")).body[0].name, "Rexy");
    assert.equal((await sitter.a.patch(`/api/dogs/${pet.id}`, { name: "Hacked" })).status, 403);
    assert.equal((await stranger.a.patch(`/api/dogs/${pet.id}`, { name: "Hacked" })).status, 404);
    assert.equal((await owner.a.patch(`/api/dogs/${pet.id}`, { name: "" })).status, 400);
    assert.equal((await owner.a.patch(`/api/dogs/${pet.id}`, { name: "x".repeat(61) })).status, 400);
  });

  it("deleting removes the pet, its medications, history, team access and codes", async () => {
    const { owner, sitter, stranger, pet, med } = await setup();
    await sitter.a.post(`/api/meds/${med.id}/logs`, { status: "given" });
    assert.equal((await sitter.a.del(`/api/dogs/${pet.id}`)).status, 403);
    assert.equal((await stranger.a.del(`/api/dogs/${pet.id}`)).status, 404);
    assert.equal((await owner.a.del(`/api/dogs/${pet.id}`)).status, 200);
    assert.deepEqual((await owner.a.get("/api/dogs")).body, []);
    assert.deepEqual((await sitter.a.get("/api/dogs")).body, []);
    assert.equal((await owner.a.get(`/api/meds/${med.id}/logs`)).status, 404);
    for (const t of ["medications", "med_logs", "dog_members", "invites"]) {
      const { rows } = await ctx.pool.query(`SELECT count(*)::int AS n FROM ${t} WHERE ${t === "medications" ? "dog_id" : t === "med_logs" ? "medication_id" : "dog_id"} = $1`, [t === "med_logs" ? med.id : pet.id]);
      assert.equal(rows[0].n, 0, t);
    }
    assert.equal((await owner.a.del(`/api/dogs/${pet.id}`)).status, 404);
  });

  it("deleting one pet leaves other people's pets alone", async () => {
    const { owner, pet } = await setup();
    const other = await user("Other Owner");
    const otherPet = (await other.a.post("/api/dogs", { name: "Max" })).body;
    await owner.a.del(`/api/dogs/${pet.id}`);
    assert.equal((await other.a.get("/api/dogs")).body[0].id, otherPet.id);
  });
});

describe("medications: edit and delete", () => {
  it("the owner can edit details; counts are unchanged; others cannot", async () => {
    const { owner, sitter, stranger, med } = await setup();
    const ok = await owner.a.patch(`/api/meds/${med.id}`, { name: "Apoquel XR", dose: "", schedule: "9am daily", pills_per_dose: 1 });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.name, "Apoquel XR");
    assert.equal(ok.body.dose, null);
    assert.equal(ok.body.schedule, "9am daily");
    assert.equal(ok.body.pills_per_dose, 1);
    assert.equal(ok.body.pills_remaining, 10);
    assert.equal((await sitter.a.patch(`/api/meds/${med.id}`, { name: "Hacked" })).status, 403);
    assert.equal((await stranger.a.patch(`/api/meds/${med.id}`, { name: "Hacked" })).status, 404);
  });

  it("validates edits and supports partial updates", async () => {
    const { owner, med } = await setup();
    assert.equal((await owner.a.patch(`/api/meds/${med.id}`, { name: "" })).status, 400);
    assert.equal((await owner.a.patch(`/api/meds/${med.id}`, { name: "x".repeat(101) })).status, 400);
    assert.equal((await owner.a.patch(`/api/meds/${med.id}`, { pills_per_dose: 0 })).status, 400);
    assert.equal((await owner.a.patch(`/api/meds/${med.id}`, { pills_per_dose: "abc" })).status, 400);
    const partial = await owner.a.patch(`/api/meds/${med.id}`, { schedule: "evening" });
    assert.equal(partial.body.name, "Apoquel");
    assert.equal(partial.body.dose, "16 mg");
    assert.equal(partial.body.schedule, "evening");
    assert.equal((await owner.a.patch(`/api/meds/${med.id}`, { pills_per_dose: null })).body.pills_per_dose, 2);
  });

  it("deleting removes the medication and its history; only the owner may", async () => {
    const { owner, sitter, stranger, pet, med } = await setup();
    await owner.a.post(`/api/meds/${med.id}/logs`, { status: "given" });
    assert.equal((await sitter.a.del(`/api/meds/${med.id}`)).status, 403);
    assert.equal((await stranger.a.del(`/api/meds/${med.id}`)).status, 404);
    assert.equal((await owner.a.del(`/api/meds/${med.id}`)).status, 200);
    assert.deepEqual((await owner.a.get(`/api/dogs/${pet.id}/meds`)).body, []);
    const { rows } = await ctx.pool.query("SELECT count(*)::int AS n FROM med_logs WHERE medication_id = $1", [med.id]);
    assert.equal(rows[0].n, 0);
  });
});

describe("undo the last entry", () => {
  const pills = async (a, petId) => (await a.get(`/api/dogs/${petId}/meds`)).body[0].pills_remaining;

  it("restores the pills and removes the entry", async () => {
    const { owner, pet, med } = await setup();
    const log = (await owner.a.post(`/api/meds/${med.id}/logs`, { status: "given" })).body;
    assert.equal(await pills(owner.a, pet.id), 8);
    assert.equal((await owner.a.del(`/api/meds/${med.id}/logs/${log.id}`)).status, 200);
    assert.equal(await pills(owner.a, pet.id), 10);
    assert.deepEqual((await owner.a.get(`/api/meds/${med.id}/logs`)).body, []);
  });

  it("undoing a skipped entry changes no pills", async () => {
    const { owner, pet, med } = await setup();
    const log = (await owner.a.post(`/api/meds/${med.id}/logs`, { status: "skipped" })).body;
    assert.equal((await owner.a.del(`/api/meds/${med.id}/logs/${log.id}`)).status, 200);
    assert.equal(await pills(owner.a, pet.id), 10);
  });

  it("only the newest entry can be undone, and only it is flagged can_undo", async () => {
    const { owner, med } = await setup();
    const first = (await owner.a.post(`/api/meds/${med.id}/logs`, { status: "given" })).body;
    const second = (await owner.a.post(`/api/meds/${med.id}/logs`, { status: "skipped" })).body;
    const logs = (await owner.a.get(`/api/meds/${med.id}/logs`)).body;
    assert.deepEqual(logs.map((l) => [l.id, l.can_undo]), [[second.id, true], [first.id, false]]);
    assert.equal((await owner.a.del(`/api/meds/${med.id}/logs/${first.id}`)).status, 409);
    assert.equal((await owner.a.del(`/api/meds/${med.id}/logs/999999`)).status, 409);
  });

  it("a sitter can undo their own recent entry but not the owner's, nor an old one", async () => {
    const { owner, sitter, pet, med } = await setup();
    const ownerLog = (await owner.a.post(`/api/meds/${med.id}/logs`, { status: "given" })).body;
    assert.equal((await sitter.a.get(`/api/meds/${med.id}/logs`)).body[0].can_undo, false);
    assert.equal((await sitter.a.del(`/api/meds/${med.id}/logs/${ownerLog.id}`)).status, 403);

    const mine = (await sitter.a.post(`/api/meds/${med.id}/logs`, { status: "given" })).body;
    assert.equal((await sitter.a.get(`/api/meds/${med.id}/logs`)).body[0].can_undo, true);

    // age both entries (keeping the sitter's the newest) so the one-hour window has passed
    await ctx.pool.query("UPDATE med_logs SET logged_at = now() - interval '3 hours' WHERE id = $1", [ownerLog.id]);
    await ctx.pool.query("UPDATE med_logs SET logged_at = now() - interval '2 hours' WHERE id = $1", [mine.id]);
    assert.equal((await sitter.a.get(`/api/meds/${med.id}/logs`)).body[0].can_undo, false);
    assert.equal((await sitter.a.del(`/api/meds/${med.id}/logs/${mine.id}`)).status, 403);
    // the owner can still take it back
    assert.equal((await owner.a.get(`/api/meds/${med.id}/logs`)).body[0].can_undo, true);
    assert.equal((await owner.a.del(`/api/meds/${med.id}/logs/${mine.id}`)).status, 200);
    assert.equal(await pills(owner.a, pet.id), 8);
  });

  it("strangers get 404, and restored pills never exceed the bottle size", async () => {
    const { owner, stranger, pet, med } = await setup();
    const log = (await owner.a.post(`/api/meds/${med.id}/logs`, { status: "given" })).body;
    assert.equal((await stranger.a.del(`/api/meds/${med.id}/logs/${log.id}`)).status, 404);
    // a refill after the dose means undoing must not push the count past the new total
    await owner.a.post(`/api/meds/${med.id}/refill`, { pills: 3 });
    await owner.a.del(`/api/meds/${med.id}/logs/${log.id}`);
    assert.equal(await pills(owner.a, pet.id), 3);
  });
});

describe("feedback", () => {
  it("saves feedback from a logged-in person", async () => {
    const { a, id } = await user("Fiona Feedback");
    const r = await a.post("/api/feedback", { kind: "idea", message: "  Add reminders please  " });
    assert.equal(r.status, 201);
    const { rows } = await ctx.pool.query("SELECT user_id, kind, message FROM feedback WHERE user_id = $1", [id]);
    assert.deepEqual(rows, [{ user_id: id, kind: "idea", message: "Add reminders please" }]);
  });

  it("requires a login, a message, and a sensible length; unknown kinds become 'other'", async () => {
    const { a, id } = await user("Gus Guest");
    assert.equal((await agent(ctx.base).post("/api/feedback", { kind: "bug", message: "hi" })).status, 401);
    assert.equal((await a.post("/api/feedback", { kind: "bug", message: "   " })).status, 400);
    assert.equal((await a.post("/api/feedback", { kind: "bug" })).status, 400);
    assert.equal((await a.post("/api/feedback", { kind: "bug", message: "x".repeat(2001) })).status, 400);
    assert.equal((await a.post("/api/feedback", { kind: "<script>", message: "hello" })).status, 201);
    const { rows } = await ctx.pool.query("SELECT kind FROM feedback WHERE user_id = $1", [id]);
    assert.deepEqual(rows, [{ kind: "other" }]);
  });

  it("caps feedback at 20 a day per person", async () => {
    const { a } = await user("Spammy Sam");
    for (let i = 0; i < 20; i++) assert.equal((await a.post("/api/feedback", { kind: "other", message: `note ${i}` })).status, 201);
    assert.equal((await a.post("/api/feedback", { kind: "other", message: "one more" })).status, 429);
  });

  it("keeps the message if the person later deletes their account", async () => {
    const { a, id } = await user("Gone Soon");
    await a.post("/api/feedback", { kind: "praise", message: "Loved it" });
    await ctx.pool.query("DELETE FROM users WHERE id = $1", [id]);
    const { rows } = await ctx.pool.query("SELECT user_id, message FROM feedback WHERE message = 'Loved it'");
    assert.deepEqual(rows, [{ user_id: null, message: "Loved it" }]);
  });
});
