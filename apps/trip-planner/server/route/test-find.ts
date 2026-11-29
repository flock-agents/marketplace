// Tests only: a row's options come only from a find (spec rev 3 §5), so a test that sends a job's answer with add_candidates
// first opens a find on the row, as the Find button would: a row still to do turns searching; any other row gets a Find more's
// wait (`more:<row>`), so its status is left as it is.
import { eq } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { route_rows, asks } from "../db/schema";
import { candidates } from "../search/schema";

export function openFind(kit: Pick<Kit, "db">, rowId: string): void {
  const r = kit.db.select().from(route_rows).where(eq(route_rows.id, rowId)).get() as { status: string } | undefined;
  if (!r || r.status === "searching" || r.status === "no_answer") return;
  if (kit.db.select().from(asks).where(eq(asks.key, `more:${rowId}`)).get()) return;
  if (r.status === "todo") { kit.db.update(route_rows).set({ status: "searching" } as any).where(eq(route_rows.id, rowId)).run(); return; }
  const ids = (kit.db.select({ id: candidates.id }).from(candidates).where(eq(candidates.row_id, rowId)).all() as { id: string }[]).map((c) => c.id).sort();
  kit.db.insert(asks).values({ key: `more:${rowId}`, asked_at: new Date().toISOString(), base: JSON.stringify(ids), updated_by: "app" } as any).run();
}

/** The agent's ops with add_candidates for a row answering a find opened just before. */
export function answeringFinds<T extends Record<string, any>>(kit: Pick<Kit, "db">, ops: T): T {
  return { ...ops, add_candidates: async (p: Record<string, any>, ctx: unknown) => { if (typeof p?.row_id === "string") openFind(kit, p.row_id); return ops.add_candidates(p, ctx); } };
}
