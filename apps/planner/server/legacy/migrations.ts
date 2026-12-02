// The data model's versions (docs/data-model-4.6.md): house.data_version says which a home's rows are in (null: 4.5 or older),
// and each migration moves them one version on, in order, once, inside one commit with its version set. A migration is
// additive and silent: it keeps every row's meaning (nothing dropped), logs a before/after line, and tells the family nothing.
// The older one-off moves (migrateMeaning, moveRegulars, the 2.0 profile) keep their own markers and run before these.
import { eq } from "drizzle-orm";
import { house } from "./db/schema";
import { getHouse, type Db, type Emit } from "./family";
import { commit, listLibrary, listRules, listSlots, type Change } from "./slotStore";
import { migratePlates } from "./plates";
import { migrateTypeRows } from "./dishType";

/** One version step: the version it moves a home to, and what it does (its log, for the before/after line). */
export type Migration = { version: string; name: string; run: (tx: Db, by: string, changes: Change[]) => Record<string, unknown> };

/** Every migration, oldest first. Add a new one at the end; never change one that has shipped. */
export const MIGRATIONS: readonly Migration[] = [
  { version: "4.6", name: "plates and dish types", run: (tx, by, ch) => ({ plates: migratePlates(tx, by, ch), types: migrateTypeRows(tx, by, ch) }) },
];
/** The version a home is in once every migration ran. */
export const DATA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

/** Is version a older than b ("4.5" < "4.6" < "4.10"). Null is older than any. */
export function olderThan(a: string | null, b: string): boolean {
  if (!a) return true;
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}

/** What a home holds, counted: the before and after of a migration's log line. */
const counts = (db: Db) => ({ slots: listSlots(db, { all: true }).length, rules: listRules(db).length, library: listLibrary(db).length });

/** Run every migration this home has not had, in order, each in its own commit with its version set. Returns the lines logged. */
export function runMigrations(db: Db, emit: Emit, log: (line: string) => void = (l) => console.log(`[planner] ${l}`)): string[] {
  const lines: string[] = [];
  for (const m of MIGRATIONS) {
    if (!olderThan(getHouse(db).data_version ?? null, m.version)) continue;
    const before = counts(db);
    const did = commit(db, emit, (tx, ch) => {
      const out = m.run(tx, "app", ch);
      const h = getHouse(tx);
      tx.update(house).set({ data_version: m.version }).where(eq(house.id, h.id)).run();
      return out;
    });
    const line = `data ${m.version} (${m.name}): before ${JSON.stringify(before)} after ${JSON.stringify(counts(db))} ${JSON.stringify(did)}`;
    lines.push(line);
    log(line);
  }
  return lines;
}
