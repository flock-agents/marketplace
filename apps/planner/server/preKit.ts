// The steps a saved home needs before the kit checks its tables (migrations.ts runs the rest after): fields an older build
// kept that this one keeps elsewhere, moved so nothing is lost and the kit has nothing to refuse. Each step looks at the
// tables as they are and does nothing when there is nothing to move. Silent: logged only.
import type { Database } from "bun:sqlite";

const cols = (db: Database, table: string): string[] => {
  try { return (db.query(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((c) => c.name); } catch { return []; }
};

/** One step before the kit: its name and what it does (lines for the log; none: nothing to do). */
type PreStep = { name: string; run: (db: Database) => string[] };

/** Every step, oldest first. */
export const PRE_KIT_STEPS: readonly PreStep[] = [
  // 4.2.0 builds kept who plans, cooks and shops as three house fields; they are the house's roles now (roles.ts).
  { name: "4.2 house roles", run: (db) => {
    const have = cols(db, "house"), old = ["menu_by", "cooking_by", "shopping_by"].filter((c) => have.includes(c));
    if (!old.length) return [];
    if (!have.includes("roles")) db.run(`ALTER TABLE house ADD COLUMN roles text`);
    for (const h of db.query(`SELECT id, roles, ${old.join(", ")} FROM house`).all() as Record<string, string | null>[]) {
      const said = Object.fromEntries(old.filter((c) => h[c]).map((c) => [c, h[c]]));
      if (!Object.keys(said).length) continue;
      let roles: Record<string, unknown> = {};
      try { roles = JSON.parse(h.roles ?? "{}") ?? {}; } catch { /* unreadable: start afresh, the old words kept below */ }
      const list = (v: unknown) => (Array.isArray(v) ? v : []);
      const next = { ...roles, decides: [...new Set([...list(roles.decides), ...(said.menu_by ? [said.menu_by] : [])])], shops: [...new Set([...list(roles.shops), ...(said.shopping_by ? [said.shopping_by] : [])])],
        ...(said.cooking_by ? { cooks: said.cooking_by } : {}) };
      db.run(`UPDATE house SET roles = ? WHERE id = ?`, [JSON.stringify(next), h.id!]);
    }
    for (const c of old) db.run(`ALTER TABLE house DROP COLUMN ${c}`);
    return [`house: ${old.join(", ")} moved to roles`];
  } },
  // 4.2.0 builds kept a feedback row's kind as `action` ("swapped_to"); it is `kind` now (constants.ts FEEDBACK_KINDS).
  { name: "4.2 feedback kind", run: (db) => {
    const have = cols(db, "plan_feedback");
    if (!have.includes("action")) return [];
    if (!have.includes("kind")) db.run(`ALTER TABLE plan_feedback ADD COLUMN kind text`);
    db.run(`UPDATE plan_feedback SET kind = CASE action WHEN 'swapped_to' THEN 'swapped' ELSE action END WHERE kind IS NULL`);
    const n = (db.query(`SELECT COUNT(*) AS n FROM plan_feedback`).get() as { n: number }).n;
    db.run(`ALTER TABLE plan_feedback DROP COLUMN action`);
    return [`plan_feedback: ${n} rows' action moved to kind`];
  } },
];

/** Run the steps before the kit opens the home's tables. Returns the lines logged. */
export function migrateBeforeKit(db: Database, log: (line: string) => void = (l) => console.log(`[planner] ${l}`)): string[] {
  const lines: string[] = [];
  for (const s of PRE_KIT_STEPS) {
    const out = db.transaction(() => s.run(db))();
    for (const l of out) { lines.push(l); log(`before the kit (${s.name}): ${l}`); }
  }
  return lines;
}
