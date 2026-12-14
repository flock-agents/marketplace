// Row-keeping check: an app's new version must keep every row of every released version that has a schema.
//
// For one released version (git tag <slug>-v<x.y.z>) it builds that version's database with Flock's app kit, puts a few rows in
// each of its tables, then boots the NEW version of the app on it exactly as Flock's update trial does (FLOCK_KIT_SCHEMA=check:
// the kit's planDestructive and drizzle's push plan, nothing applied) and reads the plan from the app's health route. The app's
// own steps before the kit (tables moved aside, keepTables) run as they would on a real Flock.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "fs";
import { tmpdir } from "os";
import { basename, join, resolve } from "path";

export const REPO = resolve(import.meta.dir, "..", "..");
const ROW_LOSING = new Set(["drop-table", "drop-column", "type-change", "clear-table"]);
const BOOT_TIMEOUT_MS = 60_000;
const ROWS_PER_TABLE = 3;

export type Change = { kind: string; table?: string; column?: string; from?: string; to?: string; rows?: number; message?: string };
export type Exception = { from: string; change: string; reason: string };
/** What the new version's kit said about one old database: its health body, or why it never answered. */
export type BootResult = { body?: { schema?: string; schemaChanges?: Change[]; error?: string }; problem?: string };

/** A change's stable name, as exceptions.json lists it: "drop-column events.imported". */
export const changeKey = (c: Change) => `${c.kind} ${c.table}${c.column ? `.${c.column}` : ""}`;

export function describe(c: Change): string {
  switch (c.kind) {
    case "drop-table": return `deletes the table "${c.table}" (${c.rows} rows)`;
    case "drop-column": return `deletes the field "${c.table}.${c.column}" (${c.rows} rows have it)`;
    case "type-change": return `changes "${c.table}.${c.column}" from ${c.from} to ${c.to} (${c.rows} rows)`;
    case "clear-table": return `deletes all ${c.rows} rows of "${c.table}" (the new required field "${c.column}" has no default value)`;
    default: return c.message ?? c.kind;
  }
}

/** The failures for one old version: every row-losing change with rows, not listed as a reviewed exception. Empty: rows kept. */
export function rowLosses(result: BootResult, fromTag: string, exceptions: readonly Exception[] = []): string[] {
  if (result.problem) return [`the new version did not start on ${fromTag}'s data: ${result.problem}`];
  const body = result.body ?? {};
  if (body.schema === "ok") return [];
  if (body.schema !== "drift") return [`the new version's schema step said "${body.schema}" on ${fromTag}'s data${body.error ? `: ${body.error}` : ""}`];
  const excused = (c: Change) => exceptions.some((e) => (e.from === "*" || e.from === fromTag) && (e.change === "*" || e.change === changeKey(c)));
  return (body.schemaChanges ?? [])
    .filter((c) => ROW_LOSING.has(c.kind) && (c.rows ?? 0) > 0 && !excused(c))
    .map((c) => `from ${fromTag}: ${changeKey(c)}: ${describe(c)}`);
}

export function readExceptions(slug: string): Exception[] {
  const all = JSON.parse(readFileSync(join(import.meta.dir, "exceptions.json"), "utf8")) as Record<string, Exception[]>;
  return all[slug] ?? [];
}

const git = (args: string[]) => {
  const r = Bun.spawnSync(["git", ...args], { cwd: REPO, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.toString();
};

/** The app's released versions (tags <slug>-v*), oldest first, that carry a kit schema. */
export function releasedTagsWithSchema(slug: string): string[] {
  return git(["tag", "-l", `${slug}-v*`, "--sort=v:refname"]).split("\n").filter(Boolean)
    .filter((t) => git(["ls-tree", "--name-only", t, `apps/${slug}/server/db/schema.ts`]).trim() !== "");
}

/** Kit apps: a server/db/schema.ts and the app kit among their packages. */
export function kitAppsWithSchema(): string[] {
  const apps = join(REPO, "apps");
  return Bun.spawnSync(["ls", apps]).stdout.toString().split("\n").filter(Boolean).filter((a) =>
    existsSync(join(apps, a, "server", "db", "schema.ts")) && readFileSync(join(apps, a, "package.json"), "utf8").includes("@flock/app-kit"));
}

/**
 * A scratch workspace for one app: the new version under <root>/app with its packages installed and Flock's app kit and app SDK
 * supplied from the Flock checkout the way Flock's build supplies them; <root>/node_modules points there, so old versions
 * extracted under <root> load the very same kit and drizzle.
 */
export function prepareWorkspace(appDir: string, flockDir: string): string {
  const root = mkdtempSync(join(tmpdir(), "row-keeping-"));
  const app = join(root, "app");
  const packages = join(flockDir, "flock-app", "packages");
  const manifest = JSON.parse(readFileSync(join(appDir, "flock.app.json"), "utf8"));
  // An "assemble" app gets the kit's library copied in, as Flock's build does; any other is copied as it is.
  if (manifest.assemble) require(join(packages, "app-build-tools", "assemble.ts")).assembleApp({
    template: basename(appDir), packageDir: appDir, id: "row-keeping-check", name: manifest.name, target: app, packagesDir: packages, git: false });
  else cpSync(appDir, app, { recursive: true, filter: (p) => !p.slice(appDir.length).split(/[\\/]/).includes("node_modules") });
  const install = Bun.spawnSync(["bun", "install", "--frozen-lockfile"], { cwd: app, stdout: "pipe", stderr: "pipe" });
  if (install.exitCode !== 0) throw new Error(`bun install in ${appDir}: ${install.stderr}`);
  const supply = require(join(packages, "app-kit", "check", "supply.ts"));
  supply.supplyMissingPackages(app, join(packages, "app-kit"), supply.appSdkDirs(packages));
  symlinkSync(join(app, "node_modules"), join(root, "node_modules"));
  return root;
}

/** The app as it was at `tag`, extracted under the workspace. */
export function extractVersion(root: string, slug: string, tag: string): string {
  const dest = join(root, "old", tag);
  mkdirSync(dest, { recursive: true });
  const r = Bun.spawnSync(["sh", "-c", `git archive "${tag}" "apps/${slug}" | tar -x -C "${dest}"`], { cwd: REPO, stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`extract ${tag}: ${r.stderr}`);
  return join(dest, "apps", slug);
}

function sampleValue(col: { name: string; getSQLType(): string }, i: number): string | number {
  const t = col.getSQLType().toLowerCase();
  if (t.includes("int")) return i + 1;
  if (t.includes("real") || t.includes("doub") || t.includes("floa")) return i + 0.5;
  return `r${i}`;   // ids and the text fields that name them agree, so references hold
}

/** Builds `<dataDir>/app.db` from the old version's schema with the kit, and puts ROWS_PER_TABLE rows in each of its tables. */
export async function seedOldDatabase(root: string, oldAppDir: string, dataDir: string): Promise<void> {
  const kit = await import(join(root, "app", "node_modules", "@flock", "app-kit", "src", "index.ts"));
  const { getTableColumns, getTableName } = await import(join(root, "app", "node_modules", "drizzle-orm", "index.js"));
  const schema = await import(join(oldAppDir, "server", "db", "schema.ts"));
  const tables = kit.tablesOf(schema);
  const { sqlite, db } = kit.openAppDb(dataDir);
  try {
    const all = { ...Object.fromEntries(tables.map((t: any) => [getTableName(t), t])), ...kit.KIT_TABLES };
    const status = await kit.syncSchema({ sqlite, db, schema: all, dataDir, approvals: kit.NO_APPROVALS });
    if (status.state !== "ok") throw new Error(`could not build the old database: ${status.message ?? status.state}`);
    sqlite.exec("PRAGMA foreign_keys = OFF");
    for (const t of tables) {
      const cols = Object.values(getTableColumns(t)) as any[];
      for (let i = 0; i < ROWS_PER_TABLE; i++) {
        const names = cols.map((c) => kit.q(c.name)).join(", ");
        sqlite.query(`INSERT INTO ${kit.q(getTableName(t))} (${names}) VALUES (${cols.map(() => "?").join(", ")})`)
          .run(...cols.map((c) => sampleValue(c, i)));
      }
    }
  } finally { sqlite.close(); }
}

const freePort = () => { const s = Bun.serve({ port: 0, fetch: () => new Response() }); const p = s.port; s.stop(true); return p; };
/** A free port is only free when asked: another process (a parallel test run) can take it before the app binds it. Such a boot is
 *  no answer about the app, so it is tried again, on a freshly seeded database (the first boot may have moved the rows already). */
const PORT_TRIES = 5;
const portTaken = (r: BootResult) => !!r.problem && r.problem.includes("EADDRINUSE");

/** Whether a health answer is this boot's own app: a stranger on the port (another check's app, under a parallel run) answers
 *  with another id, or none, and says nothing about these rows. */
export const ownHealth = (body: unknown, appId: string): body is NonNullable<BootResult["body"]> =>
  !!body && typeof body === "object" && (body as { appId?: unknown }).appId === appId;

/** Boots the new version on `dataDir` in the kit's check mode, with the update trial's environment, and reads its health.
 *  Each boot gets its own app id, and only a health answer naming it is read: until the app answers, or exits, a port taken by
 *  another process (the app then exits with EADDRINUSE and is tried again) can answer first. */
export async function bootInCheckMode(root: string, dataDir: string, port = freePort()): Promise<BootResult> {
  const app = join(root, "app");
  const manifest = JSON.parse(readFileSync(join(app, "flock.app.json"), "utf8"));
  const healthPath = manifest.processConfig?.healthCheckPath ?? "/api/health";
  const appId = `row-keeping-check-${crypto.randomUUID()}`;
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TMPDIR: tmpdir(),
    PORT: String(port), APP_ID: appId, APP_BASE_PATH: `/a/${appId}`, APP_DATA_DIR: dataDir, FLOCK_KIT_SCHEMA: "check" };
  const proc = Bun.spawn(["bun", "server/index.ts"], { cwd: app, env, stdout: "ignore", stderr: "pipe" });
  const until = Date.now() + BOOT_TIMEOUT_MS;
  try {
    while (Date.now() < until) {
      if (proc.exitCode !== null) return { problem: `it exited (${proc.exitCode}): ${(await new Response(proc.stderr).text()).slice(-800)}` };
      try {
        const res = await fetch(`http://127.0.0.1:${port}${healthPath}`, { signal: AbortSignal.timeout(2_000) });
        const body = await res.json();
        if (ownHealth(body, appId)) return { body };
      } catch { /* not up yet */ }
      await Bun.sleep(200);
    }
    return { problem: `no answer on ${healthPath} within ${BOOT_TIMEOUT_MS / 1000}s` };
  } finally { proc.kill(); await proc.exited; }
}

/** Every failure for `slug`'s app at `appDir` against each released version with a schema (or only `tags` when given). */
export async function checkApp(slug: string, appDir: string, flockDir: string, opts: { tags?: string[]; workspace?: string } = {}): Promise<{ checked: string[]; failures: string[] }> {
  const root = opts.workspace ?? prepareWorkspace(appDir, flockDir);
  try {
    const exceptions = readExceptions(slug);
    const tags = opts.tags ?? releasedTagsWithSchema(slug);
    const failures: string[] = [];
    for (const tag of tags) {
      const oldApp = extractVersion(root, slug, tag);
      let result: BootResult = {};
      for (let i = 0; i < PORT_TRIES && (i === 0 || portTaken(result)); i++) {
        const dataDir = join(root, "data", tag, String(i));
        await seedOldDatabase(root, oldApp, dataDir);
        result = await bootInCheckMode(root, dataDir);
      }
      failures.push(...rowLosses(result, tag, exceptions));
    }
    return { checked: tags, failures };
  } finally { if (!opts.workspace) rmSync(root, { recursive: true, force: true }); }
}
