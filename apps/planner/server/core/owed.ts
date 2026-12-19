// Butler-driven plan updates (spec 2026-12-10-planner-butler-plan-updates-design.md): tell saves what the family said and
// records here what the plan owes for it; update_plan re-plans exactly that. Plumbing only: no meaning is read here.

/** One meal they changed this time ("change Tuesday dinner to rajma"): planned again with their ask. */
/** `said`: the line that says it is saved ("Saved for this Friday only."), in update_plan's `saved` (round 4), never in tell's
 *  own answer before it (live cosmic-grove 11 Dec: it went out as a message by itself, ahead of the plan). */
export type OwedTarget = { date: string; meal: string; want?: string; remove?: string[]; said?: string };

/** What one tell left owed. `meals`/`who`: the planned meals (by meal key) and people a rule is about (loop.ts changeScope);
 *  `needs`: the need ids it changed (the re-plan's changedNeeds); `hold`: those of `who` whose change is only about their own
 *  amount (changeScope, R6-3: the other plates are kept; a target or a nutrient wish holds nothing, owner 19 Dec). An entry from
 *  before has none: nobody held. One saved before 19 Dec holding a nutrient wish is read without that hold (loop.ts heldNow). */
export type OwedEntry = { seq: number; targets: OwedTarget[]; meals: string[]; who: string[]; needs: string[]; hold?: string[] };

/** The re-plan owed, kept on the household row (householdStore owed/setOwed). Each tell adds an entry under the next `seq`;
 *  update_plan clears only the entries it planned (by seq), so a rule saved while it ran, or one it was not given, stays owed. */
export type Owed = { seq: number; entries: OwedEntry[] };

export const emptyOwed = (): Owed => ({ seq: 0, entries: [] });

export const isOwed = (o: Owed): boolean => o.entries.length > 0;

/** The entries joined: targets once per meal (the latest ask wins), meals, people and needs once each; `hold`, the people held
 *  in an entry and about nothing else in any other. */
export function joinOwed(entries: readonly OwedEntry[]): { targets: OwedTarget[]; meals: string[]; who: string[]; needs: string[]; hold: string[] } {
  const targets = new Map<string, OwedTarget>();
  for (const e of entries) for (const t of e.targets) targets.set(`${t.date}|${t.meal.toLowerCase()}`, t);
  const all = (k: "meals" | "who" | "needs") => [...new Set(entries.flatMap((e) => e[k]))];
  const notHeld = new Set(entries.flatMap((e) => e.who.filter((w) => !(e.hold ?? []).includes(w))));
  return { targets: [...targets.values()], meals: all("meals"), who: all("who"), needs: all("needs"),
    hold: [...new Set(entries.flatMap((e) => e.hold ?? []))].filter((w) => !notHeld.has(w)) };
}

/** A tell's entry added (nothing added when it owes nothing). */
export function addOwed(o: Owed, e: Omit<OwedEntry, "seq">): Owed {
  if (!e.targets.length && !e.meals.length) return o;
  const seq = o.seq + 1;
  return { seq, entries: [...o.entries, { ...e, seq }] };
}


/** What stays owed once a re-plan of the given entries (their seqs) is written. `meals` ("<date> <Meal>"): the meals
 *  re-planned, when update_plan was given some; each entry loses only those, and keeps its other meals (with its changed need
 *  ids, for them); an entry is cleared whole when every one of its meals was re-planned, or when no meals were given. */
export function clearOwedSeqs(o: Owed, seqs: ReadonlySet<number>, meals?: ReadonlySet<string>): Owed {
  const entries: OwedEntry[] = [];
  for (const e of o.entries) {
    if (!seqs.has(e.seq)) { entries.push(e); continue; }
    if (!meals) continue;
    const rest = { ...e, targets: e.targets.filter((t) => !meals.has(`${t.date} ${t.meal}`)), meals: e.meals.filter((k) => !meals.has(k)) };
    if (rest.targets.length || rest.meals.length) entries.push(rest);
  }
  return { ...o, entries };
}

/** An entry's meals ("<date> <Meal>"): the meals it asked about and the planned meals its rules are about. */
export const entryMeals = (e: OwedEntry): string[] => [...new Set([...e.targets.map((t) => `${t.date} ${t.meal}`), ...e.meals])];
