// The publish-time row-keeping check (tools/row-keeping-check): an app's new version keeps the rows of every released version.
// Needs FLOCK_DIR=<Flock checkout> for the app kit, as test:apps does.
import { afterAll, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { REPO, bootNewVersion, countRows, checkApp, extractVersion, ownHealth, prepareWorkspace, releasedTagsWithSchema, rowLosses, seedOldDatabase } from "../tools/row-keeping-check/lib";

const flockDir = process.env.FLOCK_DIR;
if (!flockDir) throw new Error("Set FLOCK_DIR to a Flock checkout (it supplies the app kit, as for test:apps).");
const made: string[] = [];
// A workspace holds a full bun install (thousands of files): deleting it takes seconds, more under a parallel test run, past bun's 5 s
// hook limit. Room for that work, as Flock's own build tests give theirs (app-build-tools tests/harness.ts CLEANUP_TIMEOUT_MS).
const CLEANUP_TIMEOUT_MS = 60_000;
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); }, CLEANUP_TIMEOUT_MS);

describe("rowLosses", () => {
  const ok = { body: { schema: "ok" } };
  const keys = ['["r0"]', '["r1"]', '["r2"]'];
  const before = { members: { columns: ["id", "name"], keys }, notes: { columns: ["id"], keys }, empty: { columns: ["id"], keys: [] } };
  it("names each loss: rows gone, a table gone, a field gone", () => {
    const after = { members: { columns: ["id"], keys: keys.slice(0, 1) } };
    expect(rowLosses(ok, before, after, "x-v1.0.0")).toEqual([
      'from x-v1.0.0: lost-rows members: deletes 2 of the 3 rows of "members"',
      'from x-v1.0.0: drop-column members.name: deletes the field "members.name" (3 rows have it)',
      'from x-v1.0.0: drop-table notes: deletes the table "notes" (3 rows)']);
  });
  it("a moved table excuses only itself: same fields, every row, one old table per new one", () => {
    const old = { a: { columns: ["id"], keys }, b: { columns: ["id"], keys }, c: { columns: ["id", "x"], keys } };
    expect(rowLosses(ok, old, { moved: { columns: ["id"], keys } }, "t")).toEqual([
      'from t: drop-table b: deletes the table "b" (3 rows)', 'from t: drop-table c: deletes the table "c" (3 rows)']);
    expect(rowLosses(ok, { c: old.c }, { wider: { columns: ["id", "x", "y"], keys } }, "t")).toHaveLength(1);
  });
  it("a key whose type changes still names the same row", () => {
    const db = (type: string, values: string) => {
      const dir = mkdtempSync(join(tmpdir(), "row-keeping-test-"));
      made.push(dir);
      const sqlite = new Database(join(dir, "app.db"));
      sqlite.exec(`CREATE TABLE n (id ${type} PRIMARY KEY, v TEXT); INSERT INTO n (id, v) VALUES ${values};`);
      sqlite.close();
      return countRows(dir);
    };
    expect(rowLosses(ok, db("INTEGER", "(1, 'a'), (2, 'b')"), db("TEXT", "('1', 'a'), ('2', 'b')"), "t")).toEqual([]);
    expect(rowLosses(ok, db("INTEGER", "(1, 'a'), (2, 'b')"), db("TEXT", "('1', 'a')"), "t")).toHaveLength(1);
  });
  it("follows rows by key: new rows never hide rows that are gone", () => {
    const after = { ...before, notes: { columns: ["id"], keys: ['["s0"]', '["s1"]', '["s2"]', '["s3"]'] } };
    expect(rowLosses(ok, before, after, "t")).toEqual(['from t: lost-rows notes: deletes 3 of the 3 rows of "notes"']);
  });
  it("passes a start that keeps rows: as before, more rows and fields, a new table, an empty table gone, a moved table, an exception", () => {
    expect(rowLosses(ok, before, before, "t")).toEqual([]);
    const grown = { members: { columns: ["id", "name", "nickname"], keys: [...keys, '["r3"]'] }, notes: before.notes, extra: { columns: ["id"], keys } };
    expect(rowLosses(ok, before, grown, "t")).toEqual([]);
    expect(rowLosses(ok, before, { members: before.members, v2_notes: { columns: ["id"], keys } }, "t")).toEqual([]);
    const noNotes = { members: before.members };
    expect(rowLosses(ok, before, { ...noNotes, v2_notes: { columns: ["id"], keys: keys.slice(1) } }, "t")).toHaveLength(1);
    expect(rowLosses(ok, before, noNotes, "t", [{ from: "t", change: "drop-table notes", reason: "r" }])).toEqual([]);
    expect(rowLosses(ok, before, noNotes, "t", [{ from: "t", change: "*", reason: "r" }])).toEqual([]);
    expect(rowLosses(ok, before, noNotes, "u", [{ from: "t", change: "*", reason: "r" }])).toHaveLength(1);
  });
  it("fails a version that does not start or whose schema step errs", () => {
    expect(rowLosses({ problem: "it exited (1)" }, before, {}, "t")[0]).toContain("did not start");
    expect(rowLosses({ body: { schema: "error", error: "boom" } }, before, before, "t")[0]).toContain("boom");
  });
});

describe("ownHealth", () => {
  it("reads only the answer that names this boot's app", () => {
    expect(ownHealth({ schema: "ok", appId: "row-keeping-check-a" }, "row-keeping-check-a")).toBe(true);
    expect(ownHealth({ schema: "ok", appId: "row-keeping-check-b" }, "row-keeping-check-a")).toBe(false);
    expect(ownHealth({ schema: "ok" }, "row-keeping-check-a")).toBe(false);
    expect(ownHealth(null, "row-keeping-check-a")).toBe(false);
  });
});

describe("family-calendar against its released versions", () => {
  const app = join(REPO, "apps", "family-calendar");
  let workspace: string | undefined;
  /** The current family-calendar's workspace, prepared once for the tests that boot it as it is. */
  const currentWorkspace = () => {
    if (!workspace) { workspace = prepareWorkspace(app, flockDir); made.push(workspace); }
    return workspace;
  };

  /** A copy of the current family-calendar with edits, each `[file under the app, from, to]`. */
  const editedCopy = (...edits: [string, string, string][]) => {
    const dir = mkdtempSync(join(tmpdir(), "row-keeping-test-"));
    made.push(dir);
    const app = join(dir, "family-calendar");
    cpSync(join(REPO, "apps", "family-calendar"), app, { recursive: true, filter: (p) => !p.includes("node_modules") });
    for (const [file, from, to] of edits) {
      const path = join(app, file);
      const text = readFileSync(path, "utf8");
      if (!text.includes(from)) throw new Error(`${file} has no ${from}`);
      writeFileSync(path, text.replace(from, to));
    }
    return app;
  };
  const SCHEMA = "server/db/schema.ts";
  // The app's own step after the kit's sync: since the kit keeps every field and row it no longer serves (its schema sync never
  // loses data), removing data is only ever the app's own explicit step, so that is where a loss is made here.
  const MOUNTED = "ensureInternalTables(kit.sqlite);";
  const ownStep = (sql: string): [string, string, string] => ["server/index.ts", MOUNTED, `${MOUNTED}\nkit.sqlite.exec(${JSON.stringify(sql)});`];

  it("a new required field without a default is refused at start, and the refusal fails the check", async () => {
    const app = editedCopy([SCHEMA, '  emoji: text("emoji"),', '  emoji: text("emoji"),\n  nickname: text("nickname").notNull(),']);
    const { failures } = await checkApp("family-calendar", app, flockDir, { tags: ["family-calendar-v4.2.0"] });
    expect(failures).toEqual([
      'the new version\'s schema step said "error" on family-calendar-v4.2.0\'s data']);
  }, 120_000);

  it("rows the app's own step deletes are caught, with the table named", async () => {
    const app = editedCopy(ownStep("DELETE FROM members"));
    const { failures } = await checkApp("family-calendar", app, flockDir, { tags: ["family-calendar-v4.2.0"] });
    expect(failures).toEqual([
      'from family-calendar-v4.2.0: lost-rows members: deletes 3 of the 3 rows of "members"']);
  }, 120_000);

  it("a field the code stops declaring is kept by the kit, so it is no loss", async () => {
    const app = editedCopy([SCHEMA, '  emoji: text("emoji"),', ""]);
    const { failures } = await checkApp("family-calendar", app, flockDir, { tags: ["family-calendar-v2.0.3"] });
    expect(failures).toEqual([]);
  }, 120_000);

  it("a field dropped from a table with rows is caught against an old release", async () => {
    const app = editedCopy([SCHEMA, '  emoji: text("emoji"),', ""], ownStep("ALTER TABLE members DROP COLUMN emoji"));
    const { failures } = await checkApp("family-calendar", app, flockDir, { tags: ["family-calendar-v2.0.3"] });
    expect(failures).toEqual([
      'from family-calendar-v2.0.3: drop-column members.emoji: deletes the field "members.emoji" (3 rows have it)']);
  }, 120_000);

  it("the current version keeps every row of 2.0.3 and every later release", async () => {
    const tags = releasedTagsWithSchema("family-calendar");
    expect(tags[0]).toBe("family-calendar-v2.0.0");
    expect(tags).toContain("family-calendar-v2.0.3");
    expect(tags).toContain("family-calendar-v4.2.0");
    const { checked, failures } = await checkApp("family-calendar", app, flockDir, { workspace: currentWorkspace() });
    expect(checked).toEqual(tags);
    expect(failures).toEqual([]);
  }, 300_000);

  it("a stranger already on the port is never read as the app's answer: the boot reports the taken port, to be tried again", async () => {
    const root = currentWorkspace();
    const dataDir = join(root, "data", "stranger");
    await seedOldDatabase(root, extractVersion(root, "family-calendar", "family-calendar-v4.2.0"), dataDir);
    // Another check's app, answering as the old shared id did, holds the port before this boot binds it.
    const stranger = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ ok: true, schema: "ok", appId: "row-keeping-check" }) });
    try {
      const result = await bootNewVersion(root, dataDir, stranger.port);
      expect(result.body).toBeUndefined();
      expect(result.problem).toContain("EADDRINUSE");
    } finally { stranger.stop(true); }
  }, 300_000);
});
