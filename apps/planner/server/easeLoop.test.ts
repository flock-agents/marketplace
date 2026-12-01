// Round 16 (owner): a meal below its Ease bar goes through the loop. First a lighter version of that meal (a quicker dish of its
// kind, the family's dish in place of someone's own, a side less, a heavy plate moved to a day with more time, a dish made extra
// the meal before), each re-scored and kept only when the meal and the week come out better: then nothing is said. When none
// works the harder meal is kept and said: a light note, or one question when far below its bar. The family's answer is learned
// for that situation only (its meal, weekday, cook, exception kind), so the same situation next week is planned with no question.
// Neutral households of several shapes; fake model only.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { addDays } from "./dates";
import { loopsOf } from "./makePlan";
import type { ModelRequest, ModelResult } from "./model";
import { savePerson } from "./profiles";
import { applyProfileChanges, getScoreProfile, scoreLog } from "./score/profileStore";
import { scorePlan } from "./score/scorePlan";
import { commit, listSlotDays, upsertLibrary, upsertSlot } from "./slotStore";
import { fakeBlocks, stepProblems } from "./replay.fixture";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
/** How much cooking is fine, as the family said it: what feedback keeps to remember (and, with `kept`, the meal it leaves as it
 *  is), and the update read's plan_style for it. */
type Effort = { said: string; level: "simple" | "elaborate"; kept?: string };
function model(effort?: Effort) {
  return async (req: ModelRequest): Promise<ModelResult> => {
    const p = req.purpose ?? "", user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    const ours = !!effort && JSON.stringify(user).includes(effort.said);
    if (p === "update: plan feedback") return ok({ edits: [], remember: ours ? [{ words: effort!.said }] : [], no_change: ours && effort!.kept ? [{ words: effort!.said, reason: effort!.kept }] : [] });
    if (p === "update: read the new lines") return ok(ours ? { plan_style: { effort: { level: effort!.level, quote: effort!.said } } } : {});
    if (p.includes("how dishes are made")) return ok(fakeBlocks(user));
    if (p.includes("contain")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
    if (p.includes("carefully")) return ok({ dishes: (user.dishes ?? []).map((d: string) => ({ dish: d, has: [] })) });
    if (p.includes("ingredients")) return ok({ dishes: (user.dishes ?? []).map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
    return ok({});
  };
}
const MON = "2026-11-30", NEXT_MON = "2026-12-07";
const NOW = () => new Date(2026, 10, 29, 10);
const LONG = { dish: "Undhiyu", minutes: 120 };

/** A household: its people, its meals, its dishes; its cooking times said. */
async function home(o: { people: string[]; slots: Parameters<typeof upsertSlot>[1][]; library: Parameters<typeof upsertLibrary>[1][]; effort?: Effort; minutes?: number }) {
  const k = await boot({ model: model(o.effort), now: NOW });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    for (const p of o.people) savePerson(tx, { name: p }, "t", ch);
    for (const s of o.slots) upsertSlot(tx, s, "t", ch);
    for (const d of o.library) upsertLibrary(tx, d, "t", ch);
  });
  applyProfileChanges(k.kit.db, k.kit.emitChange, [{ change: "cook_time", dish: LONG.dish, minutes: o.minutes ?? LONG.minutes, quote: "undhiyu takes hours" }], "t");
  return k;
}
const sabzi = (name: string) => ({ name, slot: "Lunch", kind: "Sabzi", sub: "Sabzi", origin: "setup_named" as const });

describe("a meal below its Ease bar: a lighter version first", () => {
  it("a single working adult, no cook: the two-hour sabzi on a weekday lunch gives way to a quicker one of theirs; nothing said, nothing asked", async () => {
    const k = await home({ people: ["Dev"], slots: [{ name: "Lunch", kind: "main", order: 30, templates: [{ parts: [{ kind: "Roti" }, { kind: "Sabzi" }] }] }],
      library: [sabzi("Undhiyu"), sabzi("Aloo gobi"), sabzi("Bhindi sabzi"), sabzi("Lauki sabzi"), sabzi("Cabbage sabzi")] });
    const r = await k.op("make_plan", { from: MON, days: 7 });
    expect(r.ok).toBe(true);
    const lunches = listSlotDays(k.kit.db, { from: MON, to: addDays(MON, 6) }).filter((d) => d.slot === "Lunch");
    const loops = loopsOf(k.kit.db).at(-1)!;
    // Where the fill put the long one, the loop tried a lighter one and kept it (the meal and the week better).
    const lighter = loops.loops.filter((l) => l.tries.some((t) => t.kept && /quicker than Undhiyu/.test(t.why)));
    expect(lighter.length).toBeGreaterThan(0);
    for (const l of lighter) expect(l.after.ease).toBeGreaterThan(l.before.ease);
    // No weekday lunch kept with it, and nothing said or asked about them.
    const weekday = lunches.filter((d) => !["2026-12-05", "2026-12-06"].includes(d.date!));
    expect(weekday.filter((d) => d.dishes.some((x) => x.dish === "Undhiyu"))).toEqual([]);
    for (const d of weekday) expect(d.note ?? "").not.toMatch(/bigger cook/);
    expect(r.message).not.toMatch(/Is that OK, or should I keep it simpler\?/);
  });

  it("a joint family whose cook makes lunch with breakfast: someone's own dish of the plate's kind gives way to the family's dish there", async () => {
    const k = await home({ people: ["Ravi", "Uma", "Dadi", "Kiran", "Tara"], slots: [
      { name: "Breakfast", kind: "main", order: 10, templates: [{ parts: [{ kind: "Paratha" }] }] },
      { name: "Lunch", kind: "main", order: 30, templates: [{ parts: [{ kind: "Rice" }, { kind: "Dal" }, { kind: "Sabzi" }] }] },
      { name: "Dadi's lunch", kind: "addon", addon_of: "Lunch", order: 31, usual_people: ["Dadi"], templates: [{ parts: [{ kind: "Sabzi" }] }] }],
      library: [sabzi("Aloo gobi"), sabzi("Bhindi sabzi"), sabzi("Lauki sabzi"), { name: "Tinda sabzi", slot: "Dadi's lunch", kind: "Sabzi", origin: "setup_named" as const },
        { name: "Turai sabzi", slot: "Dadi's lunch", kind: "Sabzi", origin: "setup_named" as const }] });
    k.kit.sqlite.query("UPDATE house SET cook_name = ?, cook_days = ?, cook_arrival = ?").run("Cook", "[]", JSON.stringify([{ at: "08:00", meals: ["Breakfast", "Lunch"] }]));
    const r = await k.op("make_plan", { from: MON, days: 7 });
    expect(r.ok).toBe(true);
    const loops = loopsOf(k.kit.db).at(-1)!;
    const tried = loops.loops.flatMap((l) => l.tries.filter((t) => /has the family's .* in place of/.test(t.why)));
    // Tried wherever lunch was below its bar with her own sabzi on it; kept only when the meal's Ease and the week rose.
    for (const l of loops.loops.filter((x) => x.tries.some((t) => t.kept && /in place of/.test(t.why)))) expect(l.after.ease).toBeGreaterThan(l.before.ease);
    expect(tried.length + loops.loops.filter((l) => l.after.passes).length).toBeGreaterThan(0);
    // The plan as sent is the plan the loop scored, and nothing below its bar goes unsaid.
    expect(stepProblems(k.kit.db, { runsBefore: 0, before: [], message: r.message })).toEqual([]);
  });
});

describe("no lighter version: the harder meal kept and said, asked once when far below, the answer learned for that situation", () => {
  /** Monday lunch is their undhiyu, by name (theirs: kept), for a single adult cooking on a working day. */
  const mondayUndhiyu = (effort?: Effort) => home({ people: ["Noor"], effort, minutes: 240, slots: [{ name: "Lunch", kind: "main", order: 30, templates: [
    { parts: [{ kind: "Roti" }, { kind: "Gravy", dish: "Undhiyu" }], days: ["Mon"] }, { parts: [{ kind: "Khichdi" }], days: ["Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] }] }],
    library: [{ name: "Undhiyu", slot: "Lunch", kind: "Gravy", sub: "Curry", origin: "setup_named" as const }, { name: "Phulka", slot: "Lunch", kind: "Roti", origin: "setup_named" as const }, { name: "Moong dal khichdi", slot: "Lunch", kind: "Khichdi", origin: "setup_named" as const }] });

  it("far below its bar with nothing lighter that is theirs: one question, in minutes of cooking, the situation kept as asked", async () => {
    const k = await mondayUndhiyu();
    const r = await k.op("make_plan", { from: MON, days: 7 });
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/Monday lunch needs about 4 hours of cooking\. Is that OK, or should I keep it simpler\?/);
    expect(listSlotDays(k.kit.db, { from: MON, to: MON })[0].dishes.map((x) => x.dish)).toContain("Undhiyu");
    expect(getScoreProfile(k.kit.db).situations).toEqual([expect.objectContaining({ slot: "Lunch", days: ["Mon"], cook: null, kind: null, asked: expect.objectContaining({ minutes: expect.any(Number) }) })]);
    expect(stepProblems(k.kit.db, { runsBefore: 0, before: [], message: r.message })).toEqual([]);
  });

  it("not far below: a light note on its line, no question", async () => {
    const k = await mondayUndhiyu();
    applyProfileChanges(k.kit.db, k.kit.emitChange, [{ change: "cook_time", dish: "Undhiyu", minutes: 60, quote: "undhiyu is about an hour" }], "t");
    const r = await k.op("make_plan", { from: MON, days: 7 });
    const mon = listSlotDays(k.kit.db, { from: MON, to: MON })[0];
    const s = scorePlan(k.kit.db, { from: MON, to: MON }).meals[0];
    if (s.scores.ease < getScoreProfile(k.kit.db).ease_cutoff) expect(mon.note).toMatch(/^A bigger cook today, about \d/);
    expect(r.message).not.toMatch(/Is that OK, or should I keep it simpler\?/);
  });

  it("their answer (\"that's fine\") is learned for Monday lunch only: the next week's Monday lunch is planned with no question, logged with their words", async () => {
    const FINE = "monday lunch is fine, i like making undhiyu on mondays";
    const k = await mondayUndhiyu({ said: FINE, level: "elaborate", kept: "Undhiyu stays on Monday lunch." });
    const first = await k.op("make_plan", { from: MON, days: 7 });
    expect(first.message).toMatch(/Is that OK, or should I keep it simpler\?/);
    const cutoff = getScoreProfile(k.kit.db).ease_cutoff;
    await k.op("feedback", { words: FINE, who: "Noor" });
    const learned = getScoreProfile(k.kit.db);
    // The household's own bar is as it was; Monday lunch's is learned below the meal they accepted.
    expect(learned.ease_cutoff).toBe(cutoff);
    const sit = learned.situations!.find((x) => x.slot === "Lunch" && x.days.includes("Mon"))!;
    expect(sit.ease_cutoff!).toBeLessThan(sit.asked!.ease);
    expect(sit.quote).toBe(FINE);
    expect(scoreLog(k.kit.db).at(-1)).toMatchObject({ change: "happy_to_cook_more", quote: FINE });
    expect(scoreLog(k.kit.db).at(-1)!.moved).toMatch(/^Lunch Mon: ease bar \d+(\.\d)? → \d/);
    const next = await k.op("make_plan", { from: NEXT_MON, days: 7 });
    expect(next.ok).toBe(true);
    const nextLunch = listSlotDays(k.kit.db, { from: NEXT_MON, to: NEXT_MON }).find((d) => d.slot === "Lunch")!;
    expect(nextLunch.dishes.map((x) => x.dish)).toContain("Undhiyu");
    expect(next.message).not.toMatch(/Is that OK, or should I keep it simpler\?/);
    expect(nextLunch.note ?? "").not.toMatch(/bigger cook/);
  });

  it("\"too much\" is learned the other way for that situation only: Ease weighs more there and its bar is a step higher", async () => {
    const MUCH = "monday lunch is too much work";
    const k = await mondayUndhiyu({ said: MUCH, level: "simple" });
    await k.op("make_plan", { from: MON, days: 7 });
    const before = getScoreProfile(k.kit.db);
    await k.op("feedback", { words: MUCH, who: "Noor" });
    const after = getScoreProfile(k.kit.db);
    expect(after.weights).toEqual(before.weights);
    expect(after.ease_cutoff).toBe(before.ease_cutoff);
    const sit = after.situations!.find((x) => x.slot === "Lunch")!;
    expect(sit.ease_weight).toBeGreaterThan(0);
    expect(sit.ease_cutoff!).toBeGreaterThan(before.ease_cutoff);
  });
});
