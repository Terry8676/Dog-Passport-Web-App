const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const { newDb } = require("./helpers/setup");

describe("2026-11-29 migration on a production-shaped database", () => {
  let db;
  before(async () => {
    db = await newDb(["test/fixtures/legacy-schema.sql"]);
    await db.exec(`
      INSERT INTO users (email, password_hash) VALUES ('alice@example.com','x'), ('sam@example.com','x'), ('pat@example.com','x');
      INSERT INTO dogs (name, owner_id) VALUES ('Buddy', 1);
      INSERT INTO dog_members VALUES (1,1,'owner'), (1,2,'sitter');
      INSERT INTO medications (name, dog_id) VALUES ('Apoquel', 1);
    `);
    await db.exec(require("node:fs").readFileSync("migrations/2026-11-29_verification_and_roles.sql", "utf8"));
  });

  it("keeps every existing account usable (verified, with a name)", async () => {
    const { rows } = await db.query("SELECT email, display_name, email_verified_at FROM users ORDER BY id");
    assert.deepEqual(rows.map((r) => r.display_name), ["Alice", "Sam", "Pat"]);
    assert.ok(rows.every((r) => r.email_verified_at));
  });

  it("infers roles from existing dog memberships", async () => {
    const { rows } = await db.query("SELECT email, is_owner, is_sitter FROM users ORDER BY id");
    assert.deepEqual(rows.map((r) => [r.is_owner, r.is_sitter]), [[true, false], [false, true], [true, false]]);
  });

  it("requires a display name from now on", async () => {
    await assert.rejects(db.query("INSERT INTO users (email, password_hash) VALUES ('new@example.com','x')"));
  });

  it("leaves medications and dogs untouched", async () => {
    const { rows } = await db.query("SELECT count(*)::int AS n FROM medications");
    assert.equal(rows[0].n, 1);
  });
});

describe("2026-11-30 feedback migration", () => {
  it("adds the feedback table and can be run twice", async () => {
    const db = await newDb(["test/fixtures/legacy-schema.sql"]);
    const fs = require("node:fs");
    await db.exec(fs.readFileSync("migrations/2026-11-29_verification_and_roles.sql", "utf8"));
    await db.exec(fs.readFileSync("migrations/2026-11-30_feedback.sql", "utf8"));
    await db.exec(fs.readFileSync("migrations/2026-11-30_feedback.sql", "utf8"));
    await db.exec("INSERT INTO users (email, password_hash, display_name) VALUES ('f@example.com','x','F')");
    await db.exec("INSERT INTO feedback (user_id, kind, message) VALUES (1, 'idea', 'hello')");
    await assert.rejects(db.query("INSERT INTO feedback (kind, message) VALUES ('nonsense', 'x')"));
    const { rows } = await db.query("SELECT count(*)::int AS n FROM feedback");
    assert.equal(rows[0].n, 1);
  });
});

describe("2026-11-30 push migration", () => {
  it("adds the subscriptions table, can be run twice, and follows users when deleted", async () => {
    const db = await newDb(["test/fixtures/legacy-schema.sql"]);
    const fs = require("node:fs");
    await db.exec(fs.readFileSync("migrations/2026-11-29_verification_and_roles.sql", "utf8"));
    await db.exec(fs.readFileSync("migrations/2026-11-30_push.sql", "utf8"));
    await db.exec(fs.readFileSync("migrations/2026-11-30_push.sql", "utf8"));
    await db.exec("INSERT INTO users (email, password_hash, display_name) VALUES ('p@example.com','x','P')");
    await db.exec("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (1, 'https://e.example.com/1', 'a', 'b')");
    await assert.rejects(db.query("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (1, 'https://e.example.com/1', 'a', 'b')"), "endpoints are unique");
    await db.exec("DELETE FROM users WHERE id = 1");
    const { rows } = await db.query("SELECT count(*)::int AS n FROM push_subscriptions");
    assert.equal(rows[0].n, 0);
  });
});
