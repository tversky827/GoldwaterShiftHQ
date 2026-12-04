/** Apply database migrations to DATABASE_URL (production) or the local embedded DB. */
import path from "node:path";
const url = process.env.DATABASE_URL;
if (url && !url.startsWith("pglite:") && !url.startsWith("memory:")) {
  const { Pool } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");
  const pool = new Pool({ connectionString: url });
  await resetIfAsked(pool);
  await migrate(drizzle(pool), { migrationsFolder: path.join(process.cwd(), "drizzle") });
  await pool.end();
} else {
  const { getDb } = await import("../src/db/index.ts");
  await getDb();
}
console.log("Migrations applied.");

/**
 * One-time wipe, on the owner's instruction (switching the test copy to real data).
 * RESET_DATABASE_IF_ORG="<exact organization name>": if an organization with that exact name
 * exists, every table is dropped before migrating, so the database starts empty. Once the
 * new organization is bootstrapped the old name is gone, so later restarts never wipe again.
 */
async function resetIfAsked(pool: import("pg").Pool) {
  const name = process.env.RESET_DATABASE_IF_ORG?.trim();
  if (!name) return;
  const hasTable = await pool.query(`select to_regclass('public.organizations') as t`);
  if (!hasTable.rows[0]?.t) return;
  const found = await pool.query(`select count(*)::int as n from organizations where name = $1`, [name]);
  if (!found.rows[0]?.n) {
    console.log(`RESET_DATABASE_IF_ORG: no organization named "${name}"; nothing wiped. You can remove this setting.`);
    return;
  }
  console.log(`RESET_DATABASE_IF_ORG: wiping the database (organization "${name}" found).`);
  await pool.query("drop schema if exists drizzle cascade");
  await pool.query("drop schema public cascade");
  await pool.query("create schema public");
  console.log("RESET_DATABASE_IF_ORG: database wiped; migrations will recreate every table.");
}
