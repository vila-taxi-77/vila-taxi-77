import "server-only";
import { Pool } from "pg";
import { attachDatabasePool } from "@vercel/functions";

let pool: Pool | undefined;

export function getDatabasePool() {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_NOT_CONFIGURED");
    pool = new Pool({ connectionString, max: 3, connectionTimeoutMillis: 10000, idleTimeoutMillis: 10000, statement_timeout: 10000 });
    // Do not log connection details or customer information from pg errors.
    pool.on("error", () => console.error("[database] Idle connection error"));
    attachDatabasePool(pool);
  }
  return pool;
}
