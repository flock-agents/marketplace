// The reviewed exceptions for planner 4.2.0-rc1 to rc3 (tools/row-keeping-check/exceptions.json): the current planner drops
// house.menu_by, cooking_by, shopping_by and plan_feedback.action from those versions' data. This proves the drop loses nothing:
// each version's real database, filled and started with the current planner, has every value in house.roles and plan_feedback.kind.
// Needs FLOCK_DIR=<Flock checkout> for the app kit, as row-keeping-check.test.ts does.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { rmSync } from "fs";
import { join } from "path";
import { REPO, bootNewVersion, extractVersion, prepareWorkspace, readExceptions, seedOldDatabase } from "../tools/row-keeping-check/lib";

const flockDir = process.env.FLOCK_DIR;
if (!flockDir) throw new Error("Set FLOCK_DIR to a Flock checkout (it supplies the app kit, as for test:apps).");

const VERSIONS = ["planner-v4.2.0-rc1", "planner-v4.2.0-rc2", "planner-v4.2.0-rc3"];
const MOVED = ["drop-column house.menu_by", "drop-column house.cooking_by", "drop-column house.shopping_by", "drop-column plan_feedback.action"];
/** What those versions could save: all three roles, one alone, none (each in the family's own words). */
const HOUSES = [
  { id: "r0", menu_by: "Nisha", cooking_by: "the cook", shopping_by: "each buys their own" },
  { id: "r1", menu_by: null, cooking_by: null, shopping_by: "shared" },
  { id: "r2", menu_by: null, cooking_by: null, shopping_by: null },
];
/** Every action they knew (their constants.ts FEEDBACK_ACTIONS), and the kind each is now. */
const KIND_OF = { liked: "liked", disliked: "disliked", swapped_to: "swapped", skipped: "skipped", never: "never" };
/** The home's data version (upgrades.ts), raised at the start. */
const UPGRADED = ["data_version"];

type Row = Record<string, unknown>;
const rowsOf = (dataDir: string, table: string): Row[] => {
  const db = new Database(join(dataDir, "app.db"), { readonly: true });
  try { return db.query(`SELECT * FROM ${table} ORDER BY id`).all() as Row[]; } finally { db.close(); }
};
const without = (rows: Row[], fields: string[]) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !fields.includes(k))));
/** `rows` with only the fields `like` has: the new version's added fields left out. */
const fieldsOf = (rows: Row[], like: Row[]) => rows.map((r) => Object.fromEntries(Object.keys(like[0]!).map((k) => [k, r[k]])));

describe("planner 4.2.0-rc1 to rc3: the dropped fields' values are kept under their new names", () => {
  let root: string;
  beforeAll(() => { root = prepareWorkspace(join(REPO, "apps", "planner"), flockDir); }, 300_000);
  afterAll(() => { rmSync(root, { recursive: true, force: true }); }, 300_000);

  for (const version of VERSIONS) it(version, async () => {
    const dataDir = join(root, "data", version);
    await seedOldDatabase(root, extractVersion(root, "planner", version), dataDir);
    const db = new Database(join(dataDir, "app.db"));
    for (const h of HOUSES) db.query("UPDATE house SET menu_by = ?, cooking_by = ?, shopping_by = ? WHERE id = ?").run(h.menu_by, h.cooking_by, h.shopping_by, h.id);
    const [sample] = db.query("SELECT * FROM plan_feedback WHERE id = 'r0'").all() as Row[];
    db.run("DELETE FROM plan_feedback");
    const fields = Object.keys(sample!);
    Object.keys(KIND_OF).forEach((action, i) => db.query(`INSERT INTO plan_feedback (${fields.map((f) => `"${f}"`).join(", ")}) VALUES (${fields.map(() => "?").join(", ")})`)
      .run(...(Object.values({ ...sample, id: `r${i}`, dish: `dish ${i}`, action }) as string[])));
    db.close();
    const before = { house: rowsOf(dataDir, "house"), feedback: rowsOf(dataDir, "plan_feedback") };

    // Bun lets go of a closed database's file only when its queries are collected; done now, or the start can find it locked.
    Bun.gc(true);
    expect(await bootNewVersion(root, dataDir)).toMatchObject({ body: { schema: "ok" } });

    const after = { house: rowsOf(dataDir, "house"), feedback: rowsOf(dataDir, "plan_feedback") };
    expect(after.house.map((h) => JSON.parse((h.roles as string | null) ?? "null"))).toEqual([
      { decides: ["Nisha"], shops: ["each buys their own"], cooks: "the cook" },
      { decides: [], shops: ["shared"] },
      null,
    ]);
    expect(after.feedback.map((f) => f.kind)).toEqual(Object.values(KIND_OF));
    // Nothing else of either table's rows changed.
    const oldHouse = without(before.house, ["menu_by", "cooking_by", "shopping_by", ...UPGRADED]);
    expect(fieldsOf(after.house, oldHouse)).toEqual(oldHouse);
    const oldFeedback = without(before.feedback, ["action"]);
    expect(fieldsOf(after.feedback, oldFeedback)).toEqual(oldFeedback);
  }, 120_000);

  it("the exceptions are exactly these fields of these versions", () => {
    const listed = readExceptions("planner").filter((e) => VERSIONS.includes(e.from)).map((e) => `${e.from} ${e.change}`);
    expect(listed.sort()).toEqual(VERSIONS.flatMap((v) => MOVED.map((m) => `${v} ${m}`)).sort());
  });
});
