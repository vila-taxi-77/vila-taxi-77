import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import nextEnv from "@next/env";
import pg from "pg";

nextEnv.loadEnvConfig(process.cwd());
const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10000 });
try {
  if (!process.env.DATABASE_URL) throw new Error("Missing configuration");
  await client.connect();
  await client.query("BEGIN");
  await client.query("SELECT pg_advisory_xact_lock(734798210)");
  await client.query(`CREATE TABLE IF NOT EXISTS app_schema_migrations (
    name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  for (const name of (await readdir(new URL("../migrations/", import.meta.url))).filter(name => name.endsWith(".sql")).sort()) {
    const sql = await readFile(new URL(`../migrations/${name}`, import.meta.url), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const existing = await client.query("SELECT checksum FROM app_schema_migrations WHERE name = $1", [name]);
    if (existing.rowCount) {
      if (existing.rows[0].checksum !== checksum) throw new Error("Migration checksum changed");
      console.log(`Already applied: ${name}`);
      continue;
    }
    await client.query(sql);
    await client.query("INSERT INTO app_schema_migrations (name, checksum) VALUES ($1, $2)", [name, checksum]);
    console.log(`Applied: ${name}`);
  }
  await client.query("COMMIT");
  console.log("Database migrations complete.");
} catch {
  await client.query("ROLLBACK").catch(() => {});
  console.error("Migration failed; transaction rolled back. Check database access and migration history. Credentials are not logged.");
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
