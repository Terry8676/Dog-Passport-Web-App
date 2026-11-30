const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const express = require("express");
const { setupApp, agent } = require("./helpers/setup");

let ctx;
before(async () => { ctx = await setupApp(); });
after(() => ctx.close());

describe("headers", () => {
  it("sends a strict CSP and hardening headers", async () => {
    const res = await fetch(ctx.base + "/");
    const csp = res.headers.get("content-security-policy");
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.doesNotMatch(csp, /unsafe-inline.*script|script-src[^;]*unsafe/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-powered-by"), null);
  });

  it("serves the app shell", async () => {
    const res = await fetch(ctx.base + "/");
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<html/i);
  });

  it("API responses are never cached", async () => {
    const res = await fetch(ctx.base + "/api/auth/me");
    assert.equal(res.headers.get("cache-control"), "no-store");
  });

  it("health check works without logging in", async () => {
    const res = await fetch(ctx.base + "/api/health");
    assert.deepEqual(await res.json(), { status: "ok" });
  });
});

describe("request hygiene", () => {
  it("blocks cross-site writes (mismatched Origin)", async () => {
    const r = await agent(ctx.base).call("POST", "/api/auth/login", { email: "a@b.co", password: "x" }, { Origin: "https://evil.example" });
    assert.equal(r.status, 403);
  });

  it("allows same-site writes", async () => {
    const r = await agent(ctx.base).call("POST", "/api/auth/login", { email: "a@b.co", password: "x" }, { Origin: ctx.base });
    assert.equal(r.status, 401);
  });

  it("rejects an unparseable Origin", async () => {
    const r = await agent(ctx.base).call("POST", "/api/auth/login", { email: "a@b.co", password: "x" }, { Origin: "null" });
    assert.equal(r.status, 403);
  });

  it("rejects oversized and malformed bodies cleanly", async () => {
    const big = await fetch(ctx.base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ x: "a".repeat(20000) }) });
    assert.equal(big.status, 413);
    const bad = await fetch(ctx.base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{nope" });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, "Invalid JSON");
  });

  it("returns JSON for unknown API routes", async () => {
    const res = await fetch(ctx.base + "/api/nothing-here");
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: "Not found" });
  });

  it("does not choke on non-object bodies", async () => {
    for (const body of ["[]", "null", '"hi"', "7"]) {
      const res = await fetch(ctx.base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body });
      assert.ok(res.status === 400 || res.status === 401, `${body} -> ${res.status}`);
    }
  });
});

describe("sessions", () => {
  async function makeUser() {
    const a = agent(ctx.base);
    const r = await a.post("/api/auth/signup", { email: `s${Date.now()}${Math.random()}@example.com`, name: "S", password: "correct horse", is_owner: true });
    return { a, id: r.body.id };
  }

  it("sets an httpOnly, SameSite cookie", async () => {
    const res = await fetch(ctx.base + "/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: `c${Date.now()}@example.com`, name: "C", password: "correct horse", is_owner: true }),
    });
    const cookie = res.headers.getSetCookie().join(";");
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
  });

  it("rejects forged, unsigned, expired and wrong-algorithm tokens", async () => {
    const { id } = await makeUser();
    const secret = process.env.JWT_SECRET;
    const tokens = {
      wrongSecret: jwt.sign({ id }, "another-secret-that-is-long-enough-xx"),
      expired: jwt.sign({ id }, secret, { expiresIn: -10 }),
      none: jwt.sign({ id }, "", { algorithm: "none" }),
      hs512: jwt.sign({ id }, secret, { algorithm: "HS512" }),
      junk: "not.a.jwt",
    };
    for (const [name, t] of Object.entries(tokens)) {
      const r = await fetch(ctx.base + "/api/auth/me", { headers: { Cookie: `token=${t}` } });
      assert.equal(r.status, 401, name);
    }
    const good = await fetch(ctx.base + "/api/auth/me", { headers: { Cookie: `token=${jwt.sign({ id }, secret, { algorithm: "HS256" })}` } });
    assert.equal(good.status, 200);
  });

  it("never returns password data", async () => {
    const { a } = await makeUser();
    const text = JSON.stringify((await a.get("/api/auth/me")).body);
    assert.doesNotMatch(text, /hash|password|token/i);
  });
});

describe("rate limiting", () => {
  it("returns 429 after the limit is reached", async () => {
    const { limiter } = require("../server/security");
    const app = express();
    app.use(limiter({ windowMs: 60000, limit: 3, message: "slow down", force: true }));
    app.get("/", (req, res) => res.json({ ok: true }));
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${server.address().port}/`;
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await fetch(url)).status);
    server.close();
    assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  });
});

describe("verification email", () => {
  it("escapes names so they can't inject HTML", () => {
    const { verificationEmail } = require("../server/mail");
    const msg = verificationEmail('<img src=x onerror=alert(1)>"', "https://app.example/?verify=abc");
    assert.doesNotMatch(msg.html, /<img/);
    assert.match(msg.html, /&lt;img/);
  });

  it("builds links from APP_URL, not from request headers", async () => {
    process.env.APP_URL = "https://real.example";
    const { outbox } = require("../server/mail");
    const a = agent(ctx.base);
    await a.call("POST", "/api/auth/signup", { email: "hostile@example.com", name: "H", password: "correct horse", is_owner: true }, { "X-Forwarded-Host": "evil.example" });
    const msg = outbox.find((m) => m.to === "hostile@example.com");
    delete process.env.APP_URL;
    assert.match(msg.text, /https:\/\/real\.example\/\?verify=/);
    assert.doesNotMatch(msg.text, /evil\.example/);
  });
});
