const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setupApp, agent } = require("./helpers/setup");
const { seedDemo, DEMO_PASSWORD, DEMO_ACCOUNTS } = require("../server/demo");

let ctx;
before(async () => { ctx = await setupApp(); });
after(() => ctx.close());

describe("demo data", () => {
  it("creates three accounts that can log in, with pets in both roles", async () => {
    await seedDemo(ctx.pool);
    const avery = agent(ctx.base);
    const login = await avery.post("/api/auth/login", { email: DEMO_ACCOUNTS.avery.email, password: DEMO_PASSWORD });
    assert.equal(login.status, 200);
    assert.equal(login.body.verified, true);
    const pets = (await avery.get("/api/dogs")).body.map((p) => `${p.name}:${p.role}`).sort();
    assert.deepEqual(pets, ["Biscuit:owner", "Juniper:sitter", "Mochi:owner"]);
    const sam = agent(ctx.base);
    await sam.post("/api/auth/login", { email: DEMO_ACCOUNTS.sam.email, password: DEMO_PASSWORD });
    assert.deepEqual((await sam.get("/api/dogs")).body.map((p) => `${p.name}:${p.role}`), ["Biscuit:sitter"]);
  });

  it("has history, a low-pill medication, and one untracked medication", async () => {
    const avery = agent(ctx.base);
    await avery.post("/api/auth/login", { email: DEMO_ACCOUNTS.avery.email, password: DEMO_PASSWORD });
    const pets = (await avery.get("/api/dogs")).body;
    const biscuit = pets.find((p) => p.name === "Biscuit");
    const meds = (await avery.get(`/api/dogs/${biscuit.id}/meds`)).body;
    const carprofen = meds.find((m) => m.name === "Carprofen");
    assert.ok(carprofen.pills_remaining < carprofen.pills_total && carprofen.pills_remaining <= 7, "carprofen should be running low");
    const logs = (await avery.get(`/api/meds/${meds[0].id}/logs`)).body;
    assert.ok(logs.length >= 5);
    assert.ok(logs.every((l) => l.logged_by_name));
    const juniper = pets.find((p) => p.name === "Juniper");
    const jMeds = (await avery.get(`/api/dogs/${juniper.id}/meds`)).body;
    assert.ok(jMeds.some((m) => m.pills_total === null));
  });

  it("is safe to run again: it resets only the demo accounts", async () => {
    const bystander = agent(ctx.base);
    await bystander.post("/api/auth/signup", { email: "real.person@example.com", name: "Real Person", password: "correct horse", is_owner: true });
    await ctx.pool.query("UPDATE users SET email_verified_at = now() WHERE email = 'real.person@example.com'");
    await bystander.post("/api/dogs", { name: "Rex" });

    await seedDemo(ctx.pool);
    await seedDemo(ctx.pool);

    assert.equal((await bystander.get("/api/dogs")).body[0].name, "Rex");
    const { rows } = await ctx.pool.query("SELECT count(*)::int AS n FROM users WHERE email LIKE 'demo.%@example.com'");
    assert.equal(rows[0].n, 3);
    const pets = await ctx.pool.query("SELECT count(*)::int AS n FROM dogs WHERE name IN ('Biscuit','Mochi','Juniper')");
    assert.equal(pets.rows[0].n, 3);
  });
});
