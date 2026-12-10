// The check (verify) must not undo what the family's fresh lines just said, without putting something in its place. A slot or where
// item the read added in this message can be removed by the check only when the check also gives it a replacement for the same
// person (a where item for the same person and meal, or, for a slot, a packed where item on a main meal for that child and no need
// behind the slot); two items the read added for one person and meal: the latest stays. And a where item the read added for a
// person's meal takes the place of a saved one for the same person and meal on the same days (or fewer) that says something else
// (home, then "packed"): code, not the model, decides.
import type { Changes } from "./edits";
import type { Household, WhereRule } from "./types";

const low = (s: unknown) => String(s ?? "").trim().toLowerCase();
const MAIN = new Set(["breakfast", "lunch", "dinner"]);
const days = (w: Partial<WhereRule>) => (w.weekdays?.length ? w.weekdays : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
const keyOf = (w: Partial<WhereRule>) => [w.who, w.meal, w.where].map(low).join("|");
const person = (w: Partial<WhereRule>) => `${low(w.who)}|${low(w.meal)}`;

/** The check may remove only what the read added in this same message: a need or slot saved before it is never removed by it. */
function keepSaved(before: Household, c: Changes, log: (line: string) => void): Changes {
  const hadNeed = new Set(before.tree.flatMap((n) => n.needs ?? []).map((n) => low(n.id)));
  const hadSlot = new Set(before.routine.meals.flatMap((m) => [low(m.id), low(m.name)]));
  const keep = (ids: string[] | undefined, had: Set<string>) => (ids ?? []).filter((id) => {
    if (!had.has(low(id))) return true;
    log(`verify: dropped removal of saved ${id}`);
    return false;
  });
  return { ...c,
    ...(c.needs?.remove ? { needs: { ...c.needs, remove: keep(c.needs.remove, hadNeed) } } : {}),
    ...(c.routine?.slots?.remove ? { routine: { ...c.routine, slots: { ...c.routine.slots, remove: keep(c.routine.slots.remove, hadSlot) } } } : {}) } as Changes;
}

/** The check's corrections with what the read added kept unless replaced, and the saved where items the read's new ones replace removed. */
export function keepWhatWasSaid(before: Household, read: Household, corrections: Changes, log: (line: string) => void = () => {}): Changes {
  corrections = keepSaved(before, corrections, log);
  const hadSlot = new Set(before.routine.meals.map((m) => low(m.name)));
  const hadWhere = new Set(before.routine.where.map((w) => w.id));
  const newSlots = read.routine.meals.filter((m) => !hadSlot.has(low(m.name)));
  const newWhere = read.routine.where.filter((w) => !hadWhere.has(w.id));
  const r = corrections.routine;
  const upserts = (r?.where?.upsert ?? []) as Partial<WhereRule>[];
  const gone = new Set((r?.where?.remove ?? []).map(low));
  const goneSlot = new Set((r?.slots?.remove ?? []).map(low));
  // A read-added where item stays unless the check puts one in its place for the same person and meal (or a later read-added one does).
  const blockedWhere = new Set(newWhere.filter((w, n) => {
    if (!gone.has(low(w.id))) return false;
    const later = newWhere.slice(n + 1).some((x) => person(x) === person(w) && !gone.has(low(x.id)));
    return !later && !upserts.some((u) => person(u) === person(w) && u.id !== w.id);
  }).map((w) => w.id!));
  // A read-added slot stays unless the check puts a packed main-meal where item in its place for a child it is for, and no need is behind it.
  const needBehind = (name: string) => read.tree.some((n) => n.needs.some((x) => x.meals.some((m) => low(m) === low(name))));
  const packedMain = (who: string[]) => upserts.some((u) => u.where === "packed" && MAIN.has(low(u.meal)) && (!who.length || who.includes(String(u.who))));
  const blockedSlot = new Set(newSlots.filter((s) => {
    if (!goneSlot.has(low(s.id)) && !goneSlot.has(low(s.name))) return false;
    const who = [...(s.for ?? []), ...newWhere.filter((w) => low(w.meal) === low(s.name)).map((w) => w.who)];
    return needBehind(s.name) || !packedMain(who);
  }).flatMap((s) => [low(s.id), low(s.name)]));
  const replaced = before.routine.where.filter((o) => newWhere.some((n) => person(n) === person(o) && n.where !== o.where && days(o).every((d) => days(n).includes(d))))
    .map((o) => o.id ?? keyOf(o));
  const strip = (l: { upsert?: unknown[]; remove?: string[] } | undefined, blocked: Set<string>) => (l ? { ...l, remove: (l.remove ?? []).filter((id) => !blocked.has(low(id))) } : l);
  const where = strip(r?.where, new Set([...blockedWhere].map(low))) ?? { remove: [] };
  return { ...corrections, routine: { ...r, ...(r?.slots ? { slots: strip(r.slots, blockedSlot) as never } : {}), where: { ...where, remove: [...new Set([...(where.remove ?? []), ...replaced])] } as never } };
}
