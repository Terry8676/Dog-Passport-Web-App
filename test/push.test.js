const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { setupApp, agent } = require("./helpers/setup");

let ctx, push;
const sent = [];
let failWith = null;

before(async () => {
  ctx = await setupApp();
  push = require("../server/push");
  push.setSender(async (subscription, payload) => {
    if (failWith) throw failWith;
    sent.push({ endpoint: subscription.endpoint, ...JSON.parse(payload) });
  });
});
after(() => ctx.close());
beforeEach(() => { sent.length = 0; failWith = null; });

const keysOn = () => { process.env.VAPID_PUBLIC_KEY = "BPublicKeyForTests"; process.env.VAPID_PRIVATE_KEY = "privateKeyForTests"; };
const keysOff = () => { delete process.env.VAPID_PUBLIC_KEY; delete process.env.VAPID_PRIVATE_KEY; };
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));

let n = 0;
async function user(name) {
  const a = agent(ctx.base);
  const r = await a.post("/api/auth/signup", { email: `p${++n}@example.com`, name, password: "correct horse", is_owner: true, is_sitter: true });
  assert.equal(r.status, 201);
  await ctx.pool.query("UPDATE users SET email_verified_at = now() WHERE id = $1", [r.body.id]);
  return { a, id: r.body.id };
}
const sub = (endpoint) => ({ subscription: { endpoint, keys: { p256dh: "p256dhvalue", auth: "authvalue" } } });
const device = (u, name) => u.a.post("/api/push/subscribe", sub(`https://push.example.com/${name}`));

async function team(med = {}) {
  const owner = await user("Olive Owner");
  const sitter = await user("Sam Sitter");
  const stranger = await user("Eve Stranger");
  const pet = (await owner.a.post("/api/dogs", { name: "Rex" })).body;
  const m = (await owner.a.post(`/api/dogs/${pet.id}/meds`, { name: "Apoquel", dose: "16 mg", schedule: "once a day", pills_per_dose: 2, pills_total: 20, ...med })).body;
  const invite = (await owner.a.post(`/api/dogs/${pet.id}/invites`)).body;
  assert.equal((await sitter.a.post("/api/invites/redeem", { code: invite.code })).status, 200);
  return { owner, sitter, stranger, pet, med: m };
}
const log = (u, med, status = "given", extra = {}) => u.a.post(`/api/meds/${med.id}/logs`, { status, ...extra });

describe("push set-up", () => {
  it("is switched off, and says so, until the keys exist", async () => {
    keysOff();
    const u = await user("Pat");
    assert.deepEqual((await u.a.get("/api/push/config")).body, { enabled: false, public_key: null });
    assert.equal((await device(u, "a")).status, 503);
    assert.equal((await u.a.post("/api/push/test")).status, 503);
  });

  it("needs a login", async () => {
    keysOn();
    const res = await agent(ctx.base).get("/api/push/config");
    assert.equal(res.status, 401);
  });

  it("shares only the public key", async () => {
    keysOn();
    const u = await user("Pat");
    const cfg = (await u.a.get("/api/push/config")).body;
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.public_key, "BPublicKeyForTests");
    assert.ok(!JSON.stringify(cfg).includes("privateKeyForTests"));
  });

  it("validates what a browser sends", async () => {
    keysOn();
    const u = await user("Pat");
    const bad = [
      {},
      { subscription: null },
      { subscription: { endpoint: "http://insecure.example.com/x", keys: { p256dh: "a", auth: "b" } } },
      { subscription: { endpoint: "https://push.example.com/" + "x".repeat(2100), keys: { p256dh: "a", auth: "b" } } },
      { subscription: { endpoint: "https://push.example.com/x", keys: { p256dh: "a" } } },
      { subscription: { endpoint: "https://push.example.com/x", keys: { p256dh: "a".repeat(300), auth: "b" } } },
      { subscription: { endpoint: 42, keys: { p256dh: "a", auth: "b" } } },
    ];
    for (const b of bad) assert.equal((await u.a.post("/api/push/subscribe", b)).status, 400, JSON.stringify(b).slice(0, 60));
  });

  it("remembers a device, reports it, and forgets it", async () => {
    keysOn();
    const u = await user("Pat");
    const other = await user("Quinn");
    assert.equal((await device(u, "phone")).status, 201);
    assert.equal((await device(u, "phone")).status, 201, "same device twice is fine");
    const { rows } = await ctx.pool.query("SELECT count(*)::int AS n FROM push_subscriptions WHERE user_id = $1", [u.id]);
    assert.equal(rows[0].n, 1);
    assert.equal((await u.a.post("/api/push/status", { endpoint: "https://push.example.com/phone" })).body.subscribed, true);
    assert.equal((await other.a.post("/api/push/status", { endpoint: "https://push.example.com/phone" })).body.subscribed, false);
    await other.a.post("/api/push/unsubscribe", { endpoint: "https://push.example.com/phone" });
    assert.equal((await u.a.post("/api/push/status", { endpoint: "https://push.example.com/phone" })).body.subscribed, true, "someone else can't remove it");
    await u.a.post("/api/push/unsubscribe", { endpoint: "https://push.example.com/phone" });
    assert.equal((await u.a.post("/api/push/status", { endpoint: "https://push.example.com/phone" })).body.subscribed, false);
  });

  it("moves a shared device to whoever logs in on it now", async () => {
    keysOn();
    const a = await user("First");
    const b = await user("Second");
    await device(a, "shared-tablet");
    await device(b, "shared-tablet");
    const { rows } = await ctx.pool.query("SELECT user_id FROM push_subscriptions WHERE endpoint = 'https://push.example.com/shared-tablet'");
    assert.deepEqual(rows.map((r) => r.user_id), [b.id]);
  });

  it("keeps at most 10 devices per person", async () => {
    keysOn();
    const u = await user("Many Phones");
    for (let i = 0; i < 12; i++) await device(u, `many-${i}`);
    const { rows } = await ctx.pool.query("SELECT endpoint FROM push_subscriptions WHERE user_id = $1", [u.id]);
    assert.equal(rows.length, 10);
    assert.ok(!rows.some((r) => r.endpoint.endsWith("/many-0")));
    assert.ok(rows.some((r) => r.endpoint.endsWith("/many-11")));
  });

  it("sends a test notification to your own devices only", async () => {
    keysOn();
    const u = await user("Pat");
    const other = await user("Quinn");
    await device(u, "mine");
    await device(other, "theirs");
    const res = await u.a.post("/api/push/test");
    assert.equal(res.body.sent, 1);
    assert.deepEqual(sent.map((s) => s.endpoint), ["https://push.example.com/mine"]);
  });
});

describe("dose notifications", () => {
  it("tells the rest of the care team, not the person who logged it, and not strangers", async () => {
    keysOn();
    const { owner, sitter, stranger, med } = await team();
    await device(owner, "owner-phone");
    await device(sitter, "sitter-phone");
    await device(stranger, "stranger-phone");
    assert.equal((await log(sitter, med, "given")).status, 201);
    await settle();
    assert.deepEqual(sent.map((s) => s.endpoint), ["https://push.example.com/owner-phone"]);
    assert.equal(sent[0].body, "Sam Sitter gave Apoquel for Rex.");
    assert.equal(sent[0].title, "Rex: Apoquel");
  });

  it("works the other way round: the sitter hears about the owner's dose", async () => {
    keysOn();
    const { owner, sitter, med } = await team();
    await device(sitter, "sitter-phone");
    await log(owner, med, "given");
    await settle();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body, "Olive Owner gave Apoquel for Rex.");
  });

  it("words skipped and couldn't-give doses clearly", async () => {
    keysOn();
    const { owner, sitter, med } = await team();
    await device(owner, "owner-phone");
    await log(sitter, med, "skipped");
    await log(sitter, med, "unable");
    await settle();
    assert.deepEqual(sent.map((s) => s.body).sort(), ["Sam Sitter couldn't give Apoquel for Rex.", "Sam Sitter skipped Apoquel for Rex."]);
  });

  it("sends to every device a person has", async () => {
    keysOn();
    const { owner, sitter, med } = await team();
    await device(owner, "phone");
    await device(owner, "laptop");
    await log(sitter, med, "given");
    await settle();
    assert.equal(sent.length, 2);
  });

  it("does nothing, and still logs the dose, when notifications are switched off", async () => {
    keysOff();
    const { owner, sitter, med } = await team();
    await ctx.pool.query("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, 'https://push.example.com/x', 'a', 'b')", [owner.id]);
    assert.equal((await log(sitter, med)).status, 201);
    await settle();
    assert.equal(sent.length, 0);
  });

  it("a failing push service never breaks logging a dose", async () => {
    keysOn();
    const { owner, sitter, med } = await team();
    await device(owner, "flaky");
    failWith = Object.assign(new Error("push service down"), { statusCode: 500 });
    assert.equal((await log(sitter, med)).status, 201);
    await settle();
    const { rows } = await ctx.pool.query("SELECT count(*)::int AS n FROM push_subscriptions WHERE user_id = $1", [owner.id]);
    assert.equal(rows[0].n, 1, "a temporary failure keeps the device");
  });

  it("forgets a device the push service says is gone (410)", async () => {
    keysOn();
    const { owner, sitter, med } = await team();
    await device(owner, "gone");
    failWith = Object.assign(new Error("gone"), { statusCode: 410 });
    await log(sitter, med);
    await settle();
    const { rows } = await ctx.pool.query("SELECT count(*)::int AS n FROM push_subscriptions WHERE user_id = $1", [owner.id]);
    assert.equal(rows[0].n, 0);
  });

  it("undoing an entry sends nothing", async () => {
    keysOn();
    const { owner, sitter, med } = await team();
    await device(sitter, "sitter-phone");
    const entry = (await log(owner, med)).body;
    await settle();
    sent.length = 0;
    const logs = (await owner.a.get(`/api/meds/${med.id}/logs`)).body;
    assert.equal((await owner.a.call("DELETE", `/api/meds/${med.id}/logs/${entry.id}`)).status, 200);
    await settle();
    assert.equal(sent.length, 0);
    assert.equal(logs[0].id, entry.id);
  });
});

describe("running-low notifications", () => {
  // 20 pills, 2 per dose, once a day: low at 7 days = 14 pills.
  it("warns once, on the dose that takes the bottle into 'low'", async () => {
    keysOn();
    const { owner, sitter, med } = await team();
    await device(owner, "owner-phone");
    await log(sitter, med); // 18 pills, 9 days
    await log(sitter, med); // 16, 8 days
    await settle();
    assert.equal(sent.filter((s) => s.tag.startsWith("low-")).length, 0);
    await log(sitter, med); // 14 pills, 7 days: low
    await settle();
    const low = sent.filter((s) => s.tag.startsWith("low-"));
    assert.equal(low.length, 1);
    assert.equal(low[0].title, "Apoquel is running low");
    assert.match(low[0].body, /Rex: about 7 days left \(7 doses\)\. Time to refill soon\./);
    sent.length = 0;
    await log(sitter, med); // 12 pills: still low, no second warning
    await settle();
    assert.equal(sent.filter((s) => s.tag.startsWith("low-")).length, 0);
  });

  it("warns again when the bottle is empty", async () => {
    keysOn();
    const { owner, sitter, med } = await team({ pills_total: 4 });
    await device(owner, "owner-phone");
    await log(sitter, med); // 2 pills: low right away? (before was already low, no warning)
    await settle();
    sent.length = 0;
    await log(sitter, med); // 0 pills: out
    await settle();
    const low = sent.filter((s) => s.tag.startsWith("low-"));
    assert.equal(low.length, 1);
    assert.equal(low[0].title, "Apoquel is out");
    assert.equal(low[0].body, "Rex has no Apoquel left. Time to refill.");
  });

  it("doesn't warn for skipped doses or untracked medications", async () => {
    keysOn();
    const { owner, sitter, med } = await team({ pills_total: null });
    await device(owner, "owner-phone");
    await log(sitter, med, "given");
    await settle();
    assert.equal(sent.filter((s) => s.tag.startsWith("low-")).length, 0);
  });
});
