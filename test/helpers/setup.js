// Test harness: runs the real app against an in-memory Postgres (PGlite),
// so tests need no database account, no secrets, and no network.
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "test-secret-".repeat(4);
process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test";

const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..", "..");

async function newDb(files = ["schema.sql"]) {
  const { PGlite } = require("@electric-sql/pglite");
  const db = new PGlite();
  for (const f of files) await db.exec(fs.readFileSync(path.join(root, f), "utf8"));
  const wrap = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  return {
    exec: (sql) => db.exec(sql),
    query: async (text, params) => wrap(await db.query(text, params)),
    connect: async () => ({ query: async (t, p) => wrap(await db.query(t, p)), release() {} }),
    on() {},
    end: () => db.close(),
  };
}

// Swap the app's database module for the in-memory one, then start the app on a free port.
async function setupApp() {
  const pool = await newDb();
  const dbPath = require.resolve("../../server/db");
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: pool, children: [], paths: [] };
  const app = require("../../server/app");
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { pool, base, close: async () => { server.close(); await pool.end(); } };
}

// A tiny browser stand-in: keeps cookies between requests.
function agent(base) {
  let cookie = "";
  async function call(method, url, body, headers = {}) {
    const res = await fetch(base + url, {
      method,
      headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      const value = pair.slice(i + 1);
      cookie = value ? pair : "";
    }
    let json = null;
    try { json = await res.json(); } catch {}
    return { status: res.status, body: json, headers: res.headers };
  }
  return {
    call,
    get: (u) => call("GET", u),
    post: (u, b = {}) => call("POST", u, b),
    patch: (u, b = {}) => call("PATCH", u, b),
    del: (u) => call("DELETE", u, {}),
  };
}

module.exports = { newDb, setupApp, agent, root };
