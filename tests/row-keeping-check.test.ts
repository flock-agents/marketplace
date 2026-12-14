// The publish-time row-keeping check (tools/row-keeping-check): an app's new version keeps the rows of every released version.
// Needs FLOCK_DIR=<Flock checkout> for the app kit, as test:apps does.
import { afterAll, describe, expect, it } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { REPO, bootInCheckMode, checkApp, extractVersion, ownHealth, prepareWorkspace, releasedTagsWithSchema, rowLosses, seedOldDatabase } from "../tools/row-keeping-check/lib";

const flockDir = process.env.FLOCK_DIR;
if (!flockDir) throw new Error("Set FLOCK_DIR to a Flock checkout (it supplies the app kit, as for test:apps).");
const made: string[] = [];
// A workspace holds a full bun install (thousands of files): deleting it takes seconds, more under a parallel test run, past bun's 5 s
// hook limit. Room for that work, as Flock's own build tests give theirs (app-build-tools tests/harness.ts CLEANUP_TIMEOUT_MS).
const CLEANUP_TIMEOUT_MS = 60_000;
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); }, CLEANUP_TIMEOUT_MS);

describe("rowLosses", () => {
  const clear = { kind: "clear-table", table: "events", column: "imported", rows: 19 };
  it("names a row-losing change", () => {
    expect(rowLosses({ body: { schema: "drift", schemaChanges: [clear] } }, "x-v1.0.0")).toEqual([
      'from x-v1.0.0: clear-table events.imported: deletes all 19 rows of "events" (the new required field "imported" has no default value)']);
  });
  it("passes a plan that keeps rows: no change, an empty table, an added field, a reviewed exception", () => {
    expect(rowLosses({ body: { schema: "ok" } }, "t")).toEqual([]);
    expect(rowLosses({ body: { schema: "drift", schemaChanges: [{ ...clear, rows: 0 }] } }, "t")).toEqual([]);
    expect(rowLosses({ body: { schema: "drift", schemaChanges: [] } }, "t")).toEqual([]);
    expect(rowLosses({ body: { schema: "drift", schemaChanges: [clear] } }, "t", [{ from: "t", change: "clear-table events.imported", reason: "r" }])).toEqual([]);
    expect(rowLosses({ body: { schema: "drift", schemaChanges: [clear] } }, "t", [{ from: "t", change: "*", reason: "r" }])).toEqual([]);
    expect(rowLosses({ body: { schema: "drift", schemaChanges: [clear] } }, "u", [{ from: "t", change: "*", reason: "r" }])).toHaveLength(1);
  });
  it("fails a version that does not start or whose schema step errs", () => {
    expect(rowLosses({ problem: "it exited (1)" }, "t")[0]).toContain("did not start");
    expect(rowLosses({ body: { schema: "error", error: "boom" } }, "t")[0]).toContain("boom");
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

  /** A copy of the current family-calendar with one schema edit. */
  const editedCopy = (from: string, to: string) => {
    const dir = mkdtempSync(join(tmpdir(), "row-keeping-test-"));
    made.push(dir);
    const app = join(dir, "family-calendar");
    cpSync(join(REPO, "apps", "family-calendar"), app, { recursive: true, filter: (p) => !p.includes("node_modules") });
    const schema = join(app, "server", "db", "schema.ts");
    const text = readFileSync(schema, "utf8");
    if (!text.includes(from)) throw new Error(`schema.ts has no ${from}`);
    writeFileSync(schema, text.replace(from, to));
    return app;
  };

  it("a new required field without a default fails, with the change named", async () => {
    const app = editedCopy('  emoji: text("emoji"),', '  emoji: text("emoji"),\n  nickname: text("nickname").notNull(),');
    const { failures } = await checkApp("family-calendar", app, flockDir, { tags: ["family-calendar-v4.2.0"] });
    expect(failures).toEqual([
      'from family-calendar-v4.2.0: clear-table members.nickname: deletes all 3 rows of "members" (the new required field "nickname" has no default value)']);
  }, 120_000);

  it("the 4.2.0 bug is caught: a plain 0 default reads as none to drizzle-kit and would empty 2.0.3's events", async () => {
    const app = editedCopy("default(sql`0`)", "default(0)");
    const { failures } = await checkApp("family-calendar", app, flockDir, { tags: ["family-calendar-v2.0.3"] });
    expect(failures).toEqual([
      'from family-calendar-v2.0.3: clear-table events.imported: deletes all 3 rows of "events" (the new required field "imported" has no default value)']);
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
      const result = await bootInCheckMode(root, dataDir, stranger.port);
      expect(result.body).toBeUndefined();
      expect(result.problem).toContain("EADDRINUSE");
    } finally { stranger.stop(true); }
  }, 300_000);
});
