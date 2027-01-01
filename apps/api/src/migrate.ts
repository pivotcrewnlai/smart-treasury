import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pool } from "./db.js";

const dir = join(process.cwd(), "../../db/migrations");
await pool.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, at timestamptz DEFAULT now())");
for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
  const done = await pool.query("SELECT 1 FROM schema_migrations WHERE name=$1", [f]);
  if (done.rowCount) continue;
  await pool.query(readFileSync(join(dir, f), "utf8"));
  await pool.query("INSERT INTO schema_migrations(name) VALUES ($1)", [f]);
  console.log("applied", f);
}
await pool.end();
