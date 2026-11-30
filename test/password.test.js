const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setupApp, agent } = require("./helpers/setup");

let ctx;
before(async () => { ctx = await setupApp(); });
after(() => ctx.close());

async function user(email) {
  const a = agent(ctx.base);
  assert.equal((await a.post("/api/auth/signup", { email, name: "Pat", password: "first password", is_owner: true })).status, 201);
  return a;
}
const canLogin = async (email, password) => (await agent(ctx.base).post("/api/auth/login", { email, password })).status === 200;

describe("change password", () => {
  it("needs a login", async () => {
    const res = await agent(ctx.base).patch("/api/auth/password", { current: "x", next: "another password" });
    assert.equal(res.status, 401);
  });

  it("changes the password: the new one logs in, the old one doesn't", async () => {
    const a = await user("pat@example.com");
    const res = await a.patch("/api/auth/password", { current: "first password", next: "second password" });
    assert.equal(res.status, 200);
    assert.equal(await canLogin("pat@example.com", "second password"), true);
    assert.equal(await canLogin("pat@example.com", "first password"), false);
    assert.equal((await a.get("/api/auth/me")).status, 200, "stays logged in");
  });

  it("refuses a wrong current password and changes nothing", async () => {
    const a = await user("wrong.current@example.com");
    const res = await a.patch("/api/auth/password", { current: "not my password", next: "second password" });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /current password/i);
    assert.equal(await canLogin("wrong.current@example.com", "first password"), true);
  });

  it("checks the new password's length, type and difference from the old one", async () => {
    const a = await user("rules@example.com");
    for (const next of ["short", "x".repeat(73), "first password", 12345678, null, ["a", "b"]]) {
      const res = await a.patch("/api/auth/password", { current: "first password", next });
      assert.equal(res.status, 400, `rejects ${JSON.stringify(next)}`);
    }
    assert.equal((await a.patch("/api/auth/password", { next: "second password" })).status, 400);
    assert.equal((await a.patch("/api/auth/password", {})).status, 400);
    assert.equal(await canLogin("rules@example.com", "first password"), true);
  });

  it("only changes the logged-in person's own password", async () => {
    const a = await user("mine@example.com");
    await user("theirs@example.com");
    await a.patch("/api/auth/password", { current: "first password", next: "second password" });
    assert.equal(await canLogin("theirs@example.com", "first password"), true);
  });

  it("blocks cross-site requests", async () => {
    const a = await user("csrf@example.com");
    const res = await a.call("PATCH", "/api/auth/password", { current: "first password", next: "second password" }, { Origin: "https://evil.example" });
    assert.equal(res.status, 403);
    assert.equal(await canLogin("csrf@example.com", "first password"), true);
  });
});
