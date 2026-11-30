const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setupApp, agent } = require("./helpers/setup");

let ctx, outbox;
before(async () => {
  ctx = await setupApp();
  outbox = require("../server/mail").outbox;
});
after(() => ctx.close());

const PASSWORD = "correct horse";
let n = 0;
const email = () => `user${++n}@example.com`;

// Newest verification token sent to this address.
function tokenFor(to) {
  const msg = [...outbox].reverse().find((m) => m.to === to);
  assert.ok(msg, `no email sent to ${to}`);
  const m = msg.text.match(/\?verify=([a-f0-9]{64})/);
  assert.ok(m, "no token in email");
  return m[1];
}

async function signup(extra = {}) {
  const a = agent(ctx.base);
  const e = extra.email || email();
  const r = await a.post("/api/auth/signup", { email: e, name: "Test Person", password: PASSWORD, is_owner: true, is_sitter: false, ...extra });
  return { a, e, r };
}
async function verified(extra = {}) {
  const s = await signup(extra);
  assert.equal(s.r.status, 201);
  const v = await agent(ctx.base).post("/api/auth/verify", { token: tokenFor(s.e) });
  assert.equal(v.status, 200);
  return s;
}

describe("sign up", () => {
  it("creates an unverified account, logs in, and sends one email", async () => {
    const before = outbox.length;
    const { a, e, r } = await signup();
    assert.equal(r.status, 201);
    assert.equal(r.body.verified, false);
    assert.equal(r.body.email_sent, true);
    assert.equal(r.body.is_owner, true);
    assert.equal(outbox.length, before + 1);
    assert.equal((await a.get("/api/auth/me")).body.email, e);
  });

  it("rejects bad input", async () => {
    const a = agent(ctx.base);
    const base = { email: email(), name: "Pat", password: PASSWORD, is_owner: true };
    for (const bad of [
      { email: "nope" },
      { name: "" },
      { name: "x".repeat(41) },
      { password: "short" },
      { password: "x".repeat(73) },
      { is_owner: false, is_sitter: false },
      { is_owner: "yes" },
    ]) {
      const r = await a.post("/api/auth/signup", { ...base, ...bad });
      assert.equal(r.status, 400, JSON.stringify(bad));
    }
  });

  it("refuses a duplicate email, case-insensitively", async () => {
    const { e } = await signup();
    const r = await agent(ctx.base).post("/api/auth/signup", { email: e.toUpperCase(), name: "Dup", password: PASSWORD, is_owner: true });
    assert.equal(r.status, 409);
  });

  it("never stores the token itself or the password", async () => {
    const { e } = await signup();
    const { rows } = await ctx.pool.query("SELECT password_hash, verify_token_hash FROM users WHERE email = $1", [e]);
    assert.ok(rows[0].password_hash.startsWith("$2"));
    assert.notEqual(rows[0].verify_token_hash, tokenFor(e));
    assert.equal(rows[0].verify_token_hash.length, 64);
  });
});

describe("email verification", () => {
  it("blocks dog data until verified, then allows it", async () => {
    const { a, e } = await signup();
    const blocked = await a.get("/api/dogs");
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, "email_unverified");
    assert.equal((await a.post("/api/dogs", { name: "Rex" })).status, 403);

    assert.equal((await a.post("/api/auth/verify", { token: tokenFor(e) })).status, 200);
    assert.equal((await a.get("/api/dogs")).status, 200);
    assert.equal((await a.get("/api/auth/me")).body.verified, true);
  });

  it("links are single use", async () => {
    const { e } = await signup();
    const t = tokenFor(e);
    assert.equal((await agent(ctx.base).post("/api/auth/verify", { token: t })).status, 200);
    assert.equal((await agent(ctx.base).post("/api/auth/verify", { token: t })).status, 400);
  });

  it("rejects expired, malformed, and unknown tokens", async () => {
    const { e } = await signup();
    const t = tokenFor(e);
    await ctx.pool.query("UPDATE users SET verify_expires_at = now() - interval '1 minute' WHERE email = $1", [e]);
    assert.equal((await agent(ctx.base).post("/api/auth/verify", { token: t })).status, 400);
    for (const token of ["", "abc", "x".repeat(64), "a".repeat(64), 123, null, { $ne: 1 }, ["a".repeat(64)]]) {
      assert.equal((await agent(ctx.base).post("/api/auth/verify", { token })).status, 400, JSON.stringify(token));
    }
  });

  it("verifying does not log anyone in", async () => {
    const { e } = await signup();
    const stranger = agent(ctx.base);
    await stranger.post("/api/auth/verify", { token: tokenFor(e) });
    assert.equal((await stranger.get("/api/auth/me")).status, 401);
  });

  it("resend has a cooldown, and a new link replaces the old one", async () => {
    const { a, e } = await signup();
    const first = tokenFor(e);
    const tooSoon = await a.post("/api/auth/resend");
    assert.equal(tooSoon.status, 429);
    assert.ok(tooSoon.body.retry_after >= 1 && tooSoon.body.retry_after <= 60);

    await ctx.pool.query("UPDATE users SET verify_sent_at = now() - interval '2 minutes' WHERE email = $1", [e]);
    const count = outbox.length;
    assert.equal((await a.post("/api/auth/resend")).status, 200);
    assert.equal(outbox.length, count + 1);
    const second = tokenFor(e);
    assert.notEqual(first, second);
    assert.equal((await agent(ctx.base).post("/api/auth/verify", { token: first })).status, 400);
    assert.equal((await agent(ctx.base).post("/api/auth/verify", { token: second })).status, 200);
  });

  it("resend needs a login, and is a no-op once verified", async () => {
    assert.equal((await agent(ctx.base).post("/api/auth/resend")).status, 401);
    const { a } = await verified();
    const count = outbox.length;
    const r = await a.post("/api/auth/resend");
    assert.equal(r.body.already_verified, true);
    assert.equal(outbox.length, count);
  });
});

describe("login", () => {
  it("gives the same error for a wrong password and an unknown email", async () => {
    const { e } = await verified();
    const wrongPw = await agent(ctx.base).post("/api/auth/login", { email: e, password: "wrong-password" });
    const unknown = await agent(ctx.base).post("/api/auth/login", { email: "nobody@example.com", password: "wrong-password" });
    assert.equal(wrongPw.status, 401);
    assert.equal(unknown.status, 401);
    assert.deepEqual(wrongPw.body, unknown.body);
  });

  it("works with any email casing and reports verified state", async () => {
    const { e } = await signup();
    const r = await agent(ctx.base).post("/api/auth/login", { email: ` ${e.toUpperCase()} `, password: PASSWORD });
    assert.equal(r.status, 200);
    assert.equal(r.body.verified, false);
  });

  it("logout ends the session", async () => {
    const { a } = await verified();
    assert.equal((await a.get("/api/auth/me")).status, 200);
    await a.post("/api/auth/logout");
    assert.equal((await a.get("/api/auth/me")).status, 401);
  });

  it("a deleted user's old cookie stops working immediately", async () => {
    const { a, e } = await verified();
    await ctx.pool.query("DELETE FROM users WHERE email = $1", [e]);
    assert.equal((await a.get("/api/auth/me")).status, 401);
  });
});

describe("roles", () => {
  it("lets people be owner, sitter, or both, but never neither", async () => {
    const { a } = await verified({ is_owner: false, is_sitter: true });
    assert.equal((await a.get("/api/auth/me")).body.is_owner, false);
    const both = await a.patch("/api/auth/me", { is_owner: true });
    assert.equal(both.status, 200);
    assert.deepEqual([both.body.is_owner, both.body.is_sitter], [true, true]);
    assert.equal((await a.patch("/api/auth/me", { is_owner: false, is_sitter: false })).status, 400);
    assert.equal((await a.patch("/api/auth/me", { name: "" })).status, 400);
    assert.equal((await a.patch("/api/auth/me", { name: "New Name" })).body.name, "New Name");
  });

  it("a role preference alone grants no access to anyone's dog", async () => {
    const owner = (await verified()).a;
    const dog = (await owner.post("/api/dogs", { name: "Rex" })).body;
    const outsider = (await verified({ is_owner: true, is_sitter: true })).a;
    assert.equal((await outsider.get(`/api/dogs/${dog.id}/meds`)).status, 404);
    assert.deepEqual((await outsider.get("/api/dogs")).body, []);
  });

  it("creating a dog marks you as an owner; redeeming an invite marks you as a sitter", async () => {
    const sitter = await verified({ is_owner: false, is_sitter: true });
    await sitter.a.post("/api/dogs", { name: "Mine" });
    assert.equal((await sitter.a.get("/api/auth/me")).body.is_owner, true);

    const owner = (await verified()).a;
    const dog = (await owner.post("/api/dogs", { name: "Rex" })).body;
    const invite = (await owner.post(`/api/dogs/${dog.id}/invites`)).body;
    const ownerOnly = await verified({ is_owner: true, is_sitter: false });
    assert.equal((await ownerOnly.a.post("/api/invites/redeem", { code: invite.code })).status, 200);
    assert.equal((await ownerOnly.a.get("/api/auth/me")).body.is_sitter, true);
  });
});

describe("owners and sitters", () => {
  let owner, sitter, stranger, dog, med;
  before(async () => {
    owner = (await verified({ name: "Olive Owner" })).a;
    sitter = (await verified({ name: "Sam Sitter", is_owner: false, is_sitter: true })).a;
    stranger = (await verified({ name: "Eve Stranger" })).a;
    dog = (await owner.post("/api/dogs", { name: "Rex" })).body;
    med = (await owner.post(`/api/dogs/${dog.id}/meds`, { name: "Apoquel", dose: "16mg", pills_per_dose: 2, pills_total: 10 })).body;
    const invite = (await owner.post(`/api/dogs/${dog.id}/invites`)).body;
    assert.equal((await sitter.post("/api/invites/redeem", { code: invite.code })).status, 200);
  });

  it("each person sees their own dogs with the right role", async () => {
    assert.deepEqual((await owner.get("/api/dogs")).body.map((d) => d.role), ["owner"]);
    assert.deepEqual((await sitter.get("/api/dogs")).body.map((d) => d.role), ["sitter"]);
  });

  it("someone who both owns and sits sees both kinds", async () => {
    const both = (await verified({ is_owner: true, is_sitter: true })).a;
    await both.post("/api/dogs", { name: "Mine" });
    const invite = (await owner.post(`/api/dogs/${dog.id}/invites`)).body;
    await both.post("/api/invites/redeem", { code: invite.code });
    const roles = (await both.get("/api/dogs")).body.map((d) => `${d.name}:${d.role}`).sort();
    assert.deepEqual(roles, ["Mine:owner", "Rex:sitter"]);
  });

  it("sitters can view and log, owners-only actions are refused", async () => {
    assert.equal((await sitter.get(`/api/dogs/${dog.id}/meds`)).status, 200);
    assert.equal((await sitter.post(`/api/dogs/${dog.id}/meds`, { name: "X" })).status, 403);
    assert.equal((await sitter.post(`/api/dogs/${dog.id}/invites`)).status, 403);
    assert.equal((await sitter.post(`/api/meds/${med.id}/refill`, { pills: 99 })).status, 403);
    assert.equal((await sitter.del(`/api/dogs/${dog.id}/members/${(await owner.get("/api/auth/me")).body.id}`)).status, 403);
  });

  it("logging 'given' subtracts pills and records the sitter's name, not their email", async () => {
    const r = await sitter.post(`/api/meds/${med.id}/logs`, { status: "given" });
    assert.equal(r.status, 201);
    assert.equal(r.body.pills_remaining, 8);
    assert.equal(r.body.logged_by_name, "Sam Sitter");
    const logs = (await owner.get(`/api/meds/${med.id}/logs`)).body;
    assert.equal(logs[0].logged_by_name, "Sam Sitter");
    assert.ok(!JSON.stringify(logs).includes("@"));
    await owner.post(`/api/meds/${med.id}/logs`, { status: "skipped" });
    assert.equal((await owner.get(`/api/dogs/${dog.id}/meds`)).body[0].pills_remaining, 8);
    assert.equal((await owner.post(`/api/meds/${med.id}/logs`, { status: "bogus" })).status, 400);
  });

  it("pill counts never go below zero and refills are owner-only", async () => {
    const small = (await owner.post(`/api/dogs/${dog.id}/meds`, { name: "Small", pills_per_dose: 3, pills_total: 4 })).body;
    await owner.post(`/api/meds/${small.id}/logs`, { status: "given" });
    const second = await owner.post(`/api/meds/${small.id}/logs`, { status: "given" });
    assert.equal(second.body.pills_remaining, 0);
    assert.equal(second.body.pills_used, 1);
    assert.equal((await owner.post(`/api/meds/${small.id}/refill`, { pills: 30 })).body.pills_remaining, 30);
    assert.equal((await owner.post(`/api/meds/${small.id}/refill`, { pills: -1 })).status, 400);
  });

  it("members: owners see emails, sitters see names only", async () => {
    const asOwner = (await owner.get(`/api/dogs/${dog.id}/members`)).body;
    assert.ok(asOwner.every((m) => m.email));
    const asSitter = (await sitter.get(`/api/dogs/${dog.id}/members`)).body;
    assert.ok(asSitter.every((m) => m.name && m.email === null));
  });

  it("strangers get 404 everywhere (they can't tell a dog exists)", async () => {
    for (const [method, url, body] of [
      ["get", `/api/dogs/${dog.id}/meds`],
      ["get", `/api/dogs/${dog.id}/members`],
      ["post", `/api/dogs/${dog.id}/meds`, { name: "X" }],
      ["post", `/api/dogs/${dog.id}/invites`],
      ["get", `/api/meds/${med.id}/logs`],
      ["post", `/api/meds/${med.id}/logs`, { status: "given" }],
      ["post", `/api/meds/${med.id}/refill`, { pills: 5 }],
    ]) {
      const r = await stranger[method](url, body);
      assert.equal(r.status, 404, `${method} ${url}`);
    }
  });

  it("invite codes are single use and fail the same way whether unknown or spent", async () => {
    const invite = (await owner.post(`/api/dogs/${dog.id}/invites`)).body;
    assert.equal((await stranger.post("/api/invites/redeem", { code: invite.code.toLowerCase() })).status, 200);
    const again = (await verified()).a;
    const spent = await again.post("/api/invites/redeem", { code: invite.code });
    const unknown = await again.post("/api/invites/redeem", { code: "ZZZZZZZZZZ" });
    assert.equal(spent.status, 404);
    assert.deepEqual(spent.body, unknown.body);
  });

  it("a sitter can leave; the owner cannot be removed", async () => {
    const temp = (await verified()).a;
    const tempId = (await temp.get("/api/auth/me")).body.id;
    const invite = (await owner.post(`/api/dogs/${dog.id}/invites`)).body;
    await temp.post("/api/invites/redeem", { code: invite.code });
    assert.equal((await temp.del(`/api/dogs/${dog.id}/members/${tempId}`)).status, 200);
    assert.equal((await temp.get(`/api/dogs/${dog.id}/meds`)).status, 404);
    const ownerId = (await owner.get("/api/auth/me")).body.id;
    assert.equal((await owner.del(`/api/dogs/${dog.id}/members/${ownerId}`)).status, 404);
  });

  it("enforces size caps", async () => {
    const o = (await verified()).a;
    const d = (await o.post("/api/dogs", { name: "Cap" })).body;
    for (let i = 0; i < 10; i++) assert.equal((await o.post(`/api/dogs/${d.id}/invites`)).status, 201);
    assert.equal((await o.post(`/api/dogs/${d.id}/invites`)).status, 429);
    assert.equal((await o.post("/api/dogs", { name: "x".repeat(61) })).status, 400);
    assert.equal((await o.post(`/api/dogs/${d.id}/meds`, { name: "x".repeat(101) })).status, 400);
  });
});

describe("email confirmation switched off (REQUIRE_EMAIL_VERIFICATION=false)", () => {
  before(() => { process.env.REQUIRE_EMAIL_VERIFICATION = "false"; });
  after(() => { delete process.env.REQUIRE_EMAIL_VERIFICATION; });

  it("reports the setting to the sign-up page", async () => {
    const r = await agent(ctx.base).get("/api/auth/config");
    assert.deepEqual(r.body, { verification_required: false });
  });

  it("confirms new accounts immediately and sends no email", async () => {
    const count = outbox.length;
    const { a, e, r } = await signup();
    assert.equal(r.status, 201);
    assert.equal(r.body.verified, true);
    assert.equal(r.body.email_sent, false);
    assert.equal(outbox.length, count);
    assert.equal((await a.post("/api/dogs", { name: "Rex" })).status, 201);
    const { rows } = await ctx.pool.query("SELECT email_verified_at FROM users WHERE email = $1", [e]);
    assert.ok(rows[0].email_verified_at);
  });

  it("people who joined while it was off stay confirmed once it is switched on", async () => {
    const { a, e } = await signup();
    delete process.env.REQUIRE_EMAIL_VERIFICATION; // switch confirmation back on
    try {
      assert.equal((await a.get("/api/dogs")).status, 200);
      assert.equal((await agent(ctx.base).post("/api/auth/login", { email: e, password: PASSWORD })).body.verified, true);
      assert.equal((await agent(ctx.base).get("/api/auth/config")).body.verification_required, true);
      // ...but brand-new sign-ups are asked to confirm again
      const fresh = await signup();
      assert.equal(fresh.r.body.verified, false);
      assert.equal((await fresh.a.get("/api/dogs")).status, 403);
    } finally {
      process.env.REQUIRE_EMAIL_VERIFICATION = "false";
    }
  });
});
