// Usage: npm run demo:seed -- --confirm
// Creates (or resets) three demo accounts with sample pets, medications and history in the
// database that DATABASE_URL points to. It only touches the demo accounts.
require("dotenv").config();

const { DEMO_PASSWORD, DEMO_ACCOUNTS } = require("../server/demo");

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set. Add it to your .env file first.");
    process.exit(1);
  }
  const host = new URL(process.env.DATABASE_URL).host;
  if (!process.argv.includes("--confirm")) {
    console.log(`This will create or reset the demo accounts in the database at:\n  ${host}\n`);
    console.log("It only touches these accounts:");
    Object.values(DEMO_ACCOUNTS).forEach((a) => console.log(`  ${a.email}`));
    console.log("\nIf that is the right database, run:  npm run demo:seed -- --confirm");
    process.exit(0);
  }
  const pool = require("../server/db");
  const { seedDemo } = require("../server/demo");
  await seedDemo(pool);
  await pool.end();
  console.log(`Demo data is ready in ${host}.\n`);
  console.log(`Log in with any of these (password: ${DEMO_PASSWORD}):`);
  Object.values(DEMO_ACCOUNTS).forEach((a) => console.log(`  ${a.email}  (${a.name})`));
  console.log("\nAvery both owns pets and sits for one, so start there.");
}

main().catch((err) => {
  console.error("Could not seed demo data:", err.message);
  process.exit(1);
});
