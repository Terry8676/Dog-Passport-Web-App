require("dotenv").config();
const { Pool } = require("pg");

// TLS to the database is verified: the sslmode=require in Neon's connection
// string makes pg check the certificate. Escape hatch for odd environments only:
// set DB_SSL_INSECURE=1 to skip certificate checks.
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30000,
  ...(process.env.DB_SSL_INSECURE === "1" ? { ssl: { rejectUnauthorized: false } } : {}),
});

// Neon closes idle connections. Without this listener that error would crash the server.
pool.on("error", (err) => console.error("Database pool error:", err.message));

module.exports = pool;
