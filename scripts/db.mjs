// Backup and restore of the app database.   npm run db:backup            -> backups/smart_treasury-<time>.dump (keeps the newest 14)
//                                            npm run db:restore -- <file>  -> replaces the database contents with that dump
// Uses `docker exec` when the Postgres container (ST_PG_CONTAINER, default st-pg) exists, otherwise local pg_dump/pg_restore.
// The dump holds your transactions in plain text, and your bank sessions encrypted with TOKEN_ENC_KEYS from .env:
// keep the dump private, and back up .env with it (without the same keys the saved bank connections cannot be read).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const env = { ...Object.fromEntries((existsSync(".env") ? readFileSync(".env", "utf8") : "").split("\n")
  .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])), ...process.env };
const url = new URL(env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/smart_treasury");
const db = url.pathname.slice(1), user = decodeURIComponent(url.username || "postgres");
const container = env.ST_PG_CONTAINER ?? "st-pg";
const viaDocker = spawnSync("docker", ["inspect", container], { stdio: "ignore" }).status === 0;
const pgEnv = { ...process.env, PGPASSWORD: decodeURIComponent(url.password) };
const local = (bin, args) => [bin, ["-h", url.hostname, "-p", url.port || "5432", "-U", user, ...args]];
const dir = "backups";
const [cmd, file] = process.argv.slice(2);

if (cmd === "backup") {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const out = join(dir, `smart_treasury-${new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-")}.dump`);
  const [bin, args] = viaDocker ? ["docker", ["exec", container, "pg_dump", "-U", user, "-Fc", db]] : local("pg_dump", ["-Fc", db]);
  const r = spawnSync(bin, args, { env: pgEnv, maxBuffer: 1 << 30 });
  if (r.status !== 0 || !r.stdout?.length) { console.error("Backup failed:", String(r.stderr ?? "").slice(0, 500)); process.exit(1); }
  (await import("node:fs")).writeFileSync(out, r.stdout, { mode: 0o600 });
  console.log(`Saved ${out} (${r.stdout.length} bytes) from ${viaDocker ? `container ${container}` : "local Postgres"}. Keep .env safe too.`);
  const old = readdirSync(dir).filter((f) => f.endsWith(".dump")).map((f) => [f, statSync(join(dir, f)).mtimeMs]).sort((a, b) => b[1] - a[1]).slice(14);
  for (const [f] of old) unlinkSync(join(dir, f));
} else if (cmd === "restore") {
  if (!file || !existsSync(file)) { console.error("Usage: npm run db:restore -- backups/<file>.dump   (replaces everything in the database)"); process.exit(1); }
  if (!process.argv.includes("--yes")) { console.error(`This REPLACES all data in "${db}" with ${file}. Re-run with --yes to confirm.`); process.exit(1); }
  const [bin, args] = viaDocker ? ["docker", ["exec", "-i", container, "pg_restore", "-U", user, "-d", db, "--clean", "--if-exists", "--no-owner"]]
    : local("pg_restore", ["-d", db, "--clean", "--if-exists", "--no-owner"]);
  const r = spawnSync(bin, args, { env: pgEnv, input: readFileSync(file), stdio: ["pipe", "inherit", "inherit"], maxBuffer: 1 << 30 });
  console.log(r.status === 0 ? "Restored. Restart the API." : "Restore finished with errors (see above); check before relying on it.");
  process.exit(r.status ?? 1);
} else {
  console.error("Usage: node scripts/db.mjs backup | restore <file> --yes"); process.exit(1);
}
