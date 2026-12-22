// The live cases: each is one real family message on a fixture of that family, with what must hold after it.
// Later tasks add their cases to CASES and run only those (bun evals/live-families.ts --case <id>).
import { presentAt } from "../../server/core/presence";
import { answerText } from "../lib/answer";
import { house, library } from "../../server/db/schema";
import { addOption, dishContents, listOptions } from "../../server/dishBook";
import { containsFood } from "../../server/core/contents";
import { ONE_MEAL_ON_LINE, savedRules } from "../../server/core/keep";
import type { Booted, FamilyFixture } from "../live-families";
import { eq } from "drizzle-orm";
import { _settings } from "@flock/app-kit";
import { getHouse } from "../../server/family";
import { GROCERY_DUE } from "../../server/setupFocus";
import { checkPlan, dishCount } from "../../server/core/check";
import { matches } from "../../server/core/shapes";

export type LiveCase = { id: string; family: "family-b" | "family-a" | "family-c"; now: string;
  /** `id`: the line's Flock id (its time in ms first), for a line that must count as said after something. */
  line: { who: string; relation?: string; text: string; id?: string };
  /** "tell" (default) sends `line`; "plan" plans the week starting at `line.text` (a date). */
  op?: "tell" | "plan";
  /** A change to the fixture before the run (a household as it will be after a planned cleanup). */
  prepare?: (f: FamilyFixture) => FamilyFixture;
  /** The week_start for op "plan", when `line.text` is not it. */
  week?: string;
  /** For op "plan": several weeks planned in order (the result is the last one's). */
  weeks?: string[];
  /** For op "tell": weeks planned after the line, in order (the result stays the line's). */
  then?: string[];
  /** For op "tell": the dated meals the line names. With meals the line is a change now and goes to update_plan with them, as the
   *  Butler sends it (owner, 21 Dec 2026); none: the line goes to tell. */
  meals?: { date: string; meal: string }[];
  /** Rows the fixture has no place for, written after it is seeded (an option on the dish list). */
  seed?: (k: Booted) => void;
  /** Failures, [] = pass. `r` is the operation's result. */
  check: (k: Booted, r: unknown) => string[] };

/** What the answer says (round 4: facts and a view, lib/answer.ts): the Butler words the reply from it. */
export const messageOf = (r: any): string => answerText(r);

/** The household after the run, from the case's home. */
const treeOf = (k: Booted) => k.planner.week.households.load().household;
const peopleOf = (k: Booted) => treeOf(k).tree.filter((n) => n.kind === "person");

/** family-b after the planned prod cleanup: the legacy `father` ("my dad") merged into `father-in-law` (Manish's dad). */
const dadMerged = (f: FamilyFixture): FamilyFixture => {
  const dad = f.tree.find((n) => n.id === "father"), keep = f.tree.find((n) => n.id === "father-in-law");
  return { ...f, tree: f.tree.filter((n) => n.id !== "father").map((n) => (n === keep ? { ...n, needs: [...n.needs, ...(dad?.needs ?? [])] } : n)),
    routine: { ...f.routine, where: f.routine.where.filter((w: any) => w.who !== "father") } };
};

export const CASES: LiveCase[] = [
  { id: "cg-steamed-rice-baseline", family: "family-b", now: "2026-12-08T12:00:00+05:30", meals: [{ date: "2026-12-12", meal: "Lunch" }],
    line: { who: "Manish", relation: "husband", text: "just make steamed rice for dad on saturday. No need for egg curry and separate egg, since the satti soru already has egg in it." },
    check: (_k, r) => (messageOf(r).trim() ? [] : ["the answer says nothing"]) },
  // Task 4: one person, one entry.
  // family-b after the planned prod cleanup: `father` merged into `father-in-law`, and the Mon-Fri home lunch not yet saved.
  { id: "cg-my-dad", family: "family-b", now: "2026-12-08T12:00:00+05:30",
    line: { who: "Manish", relation: "husband", text: "my dad has lunch at home" },
    prepare: (f) => dadMerged(f),
    check: (k) => {
      const f: string[] = [], h = treeOf(k);
      if (h.tree.some((n) => n.id === "father")) f.push("a father node was made");
      const fresh = h.tree.filter((n) => n.kind === "person" && !["self", "husband", "son", "father-in-law"].includes(n.id));
      if (fresh.length) f.push(`a new person was added: ${fresh.map((n) => n.id).join(", ")}`);
      if (!h.routine.where.some((w) => w.who === "father-in-law" && /lunch/i.test(w.meal) && w.where === "home")) f.push("no home-lunch where on father-in-law");
      return f;
    } },
  // The fixture as it is today, with both entries: nothing new about dad may be made.
  { id: "cg-my-dad-legacy", family: "family-b", now: "2026-12-08T12:00:00+05:30",
    line: { who: "Manish", relation: "husband", text: "my dad has lunch at home" },
    check: (k) => {
      const f: string[] = [], h = treeOf(k);
      const fresh = h.tree.filter((n) => n.kind === "person" && !["self", "husband", "son", "father", "father-in-law"].includes(n.id));
      if (fresh.length) f.push(`a new person was added: ${fresh.map((n) => n.id).join(", ")}`);
      const homeLunch = h.routine.where.filter((w) => ["father", "father-in-law"].includes(w.who) && /lunch/i.test(w.meal) && w.where === "home");
      if (homeLunch.length > 1) f.push(`a second lunch-at-home rule for dad: ${homeLunch.map((w) => w.who).join(", ")}`);
      return f;
    } },
  { id: "cg-four-eggs", family: "family-b", now: "2026-12-08T12:00:00+05:30",
    line: { who: "Manish", relation: "husband", text: "I also take my four eggs" },
    check: (k) => {
      const f: string[] = [], h = treeOf(k), at = (id: string) => h.tree.find((n) => n.id === id)?.needs.map((x) => x.text) ?? [];
      if (!at("husband").some((t) => /egg/i.test(t))) f.push("no egg need on husband");
      if (at("self").length > 3) f.push(`an egg need was added on self: ${at("self").join(" | ")}`);
      return f;
    } },
  { id: "hb-family-of-three", family: "family-a", now: "2026-12-08T12:00:00+05:30",
    line: { who: "Navi", relation: "husband", text: "We are a family of three, myself, my wife Jaya, and my four-year-old son Chirag" },
    check: (k) => {
      const f: string[] = [], p = peopleOf(k);
      if (p.some((n) => n.id === "wife" && n.name !== "Wife")) f.push("a second entry was made for Jaya (wife)");
      if (p.filter((n) => /jaya/i.test(n.name)).length > 1) f.push("Jaya is in the tree twice");
      if (p.filter((n) => /chirag/i.test(n.name)).length !== 1) f.push(`Chirag is in the tree ${p.filter((n) => /chirag/i.test(n.name)).length} times`);
      return f;
    } },
];

const restarted = (k: Booted, r: unknown): string[] => {
  const fails: string[] = [];
  const setup = (k as any).planner.week.households.load().setup;
  if (!setup.review) fails.push("setup.review is not set: the setup was not started again");
  if (setup.firstPlan) fails.push("firstPlan is still set");
  if (/already saved/i.test(String((r as any)?.focus ?? ""))) fails.push("the focus says it is already saved");
  return fails;
};
CASES.push(
  { id: "hb-restart-1", family: "family-a", now: "2026-12-08T12:00:00+05:30", line: { who: "Jaya", relation: "self", text: "lets start the meal planning from start" }, check: restarted },
  { id: "hb-restart-2", family: "family-a", now: "2026-12-08T12:00:00+05:30", line: { who: "Jaya", relation: "self", text: "do the meal planning setup again" }, check: restarted },
  { id: "hb-not-restart", family: "family-a", now: "2026-12-08T12:00:00+05:30", meals: [{ date: "2026-12-12", meal: "Dinner" }], line: { who: "Jaya", relation: "self", text: "change saturday dinner to rajma" },
    check: (k) => ((k as any).planner.week.households.load().setup.review ? ["setup.review is set: a dish change was read as a restart"] : []) },
);

// Boxes (Task 3): a separate box is a slot of its own, a tiffin that is part of a meal is that meal packed.
const SCHOOL = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const MAIN = new Set(["breakfast", "lunch", "dinner"]);
const routineOf = (k: Booted) => (k as any).planner.week.households.load().household.routine as { meals: { name: string; time?: string; weekdays?: string[]; usual?: string }[]; where: { who: string; meal: string; weekdays: string[]; where: string }[] };
const without = (re: RegExp) => (f: FamilyFixture): FamilyFixture => {
  const c = structuredClone(f);
  c.routine.meals = c.routine.meals.filter((m: any) => !re.test(m.name));
  c.routine.where = c.routine.where.filter((w: any) => !re.test(w.meal));
  c.plans = c.plans.filter((p) => !re.test(p.meal));
  // What was already saved about the box goes too, so the read has something to write.
  for (const n of c.tree) n.needs = (n.needs ?? []).filter((x: any) => !re.test(x.text ?? ""));
  return c;
};
/** A new slot (not Breakfast, Lunch, Dinner) with a time, Mon to Fri, that only `who` eats. */
const ownSlot = (who: string, known: RegExp) => (k: Booted): string[] => {
  const r = routineOf(k), fails: string[] = [];
  const slot = r.meals.find((m) => !MAIN.has(m.name.toLowerCase()) && known.test(m.name));
  if (!slot) return [`no new slot (meals: ${r.meals.map((m) => m.name).join(", ")})`];
  if (!slot.time) fails.push("the slot has no time");
  const days = slot.weekdays ?? [];
  if (days.length && !SCHOOL.every((d) => days.includes(d))) fails.push(`the slot is not Mon to Fri (${days.join(",")})`);
  if (days.some((d) => !SCHOOL.includes(d))) fails.push(`the slot is on a weekend (${days.join(",")})`);
  const h = (k as any).planner.week.households.load().household;
  const eats = presentAt(h.tree, r.where, "2026-12-14", slot.name, h.routine.meals).map((e) => e.who);
  if (eats.join() !== who) fails.push(`${eats.join(",")} eat the slot, not only ${who}`);
  const k2 = (k as any).planner.week.households.load().household.tree.find((n: any) => n.id === who);
  // A box's contents are its fill (spec 5.2; Task 9), or, as before fills, a need on the child at that slot.
  const fill = (slot as any).fill, filled = !!(fill?.own?.length || fill?.always?.length);
  if (!filled && !k2?.needs?.some((n: any) => (n.meals ?? []).some((m: string) => m === slot.name) || new RegExp(slot.name, "i").test(n.text ?? ""))) fails.push(`no fill or need on ${who} holds the box's contents`);
  return fails;
};
/** No new slot, and `who`'s `meal` is packed on school days. */
const packedMeal = (who: string, meal: string) => (k: Booted): string[] => {
  const r = routineOf(k), fails: string[] = [];
  const extra = r.meals.filter((m) => !MAIN.has(m.name.toLowerCase()));
  if (extra.length) fails.push(`a new slot was made: ${extra.map((m) => m.name).join(", ")}`);
  const w = r.where.find((x) => x.who === who && x.meal.toLowerCase() === meal.toLowerCase() && x.where === "packed");
  if (!w) fails.push(`${who} has no packed ${meal} where-item`);
  return fails;
};
CASES.push(
  { id: "hb-snack-box", family: "family-a", now: "2026-12-08T12:00:00+05:30", prepare: without(/snack/i),
    line: { who: "Naveen", relation: "husband", text: "Chirag also takes a snack box to his school, which is different from what we eat in breakfast. It's usually fresh fruit along with maybe a pancake or a paneer pakora, something which he can easily eat with his fingers." },
    check: ownSlot("son", /./) },
  { id: "hb-snack-other", family: "family-a", now: "2026-12-08T12:00:00+05:30", prepare: without(/snack/i),
    line: { who: "Jaya", relation: "self", text: "Chirag takes a snack to school on weekdays, other than breakfast and lunch. Usually fruit and a pancake." },
    check: ownSlot("son", /./) },
  { id: "cg-bus-snack", family: "family-b", now: "2026-12-08T12:00:00+05:30", prepare: without(/snack/i),
    line: { who: "Lata", relation: "self", text: "Yash has a snack on the school bus every school day: makhana or a peanut butter sandwich or a biscuit or a mixture." },
    check: ownSlot("son", /./) },
  { id: "cg-tiffin-same", family: "family-b", now: "2026-12-08T12:00:00+05:30",
    prepare: (f) => { const c = without(/tiffin|snack/i)(f); c.routine.where = c.routine.where.filter((w: any) => !(w.who === "son" && /breakfast/i.test(w.meal))); return c; },
    line: { who: "Lata", relation: "self", text: "Yash's school tiffin is one side of the breakfast that is made in the morning, one side of fruit, five almonds and one walnut." },
    // Task 9: a box with items of its own (fruit, almonds, a walnut) is a slot with a fill (spec 5.1, owner 9 Dec), no longer the meal packed.
    check: (k) => {
      const slots: any[] = routineOf(k).meals.filter((m: any) => !MAIN.has(m.name.toLowerCase()) && (m.for ?? []).includes("son"));
      const box = slots.find((m) => /breakfast/i.test(m.fill?.from?.meal ?? "") && m.fill?.always?.length);
      return box ? [] : [`no slot for the child takes the breakfast's dish with something always in it (${slots.map((m) => `${m.name}: ${JSON.stringify(m.fill ?? null)}`).join("; ") || "no slot"})`];
    } },
  { id: "hb-tiffin-counter", family: "family-a", now: "2026-12-08T12:00:00+05:30", prepare: (f) => { const c = without(/tiffin|snack/i)(f); c.routine.where = c.routine.where.filter((w: any) => !(w.who === "son" && /lunch/i.test(w.meal) && w.where === "packed")); return c; },
    line: { who: "Jaya", relation: "self", text: "Chirag takes his lunch in a tiffin to school." },
    check: packedMeal("son", "Lunch") },
  { id: "cg-one-breakfast", family: "family-b", now: "2026-12-08T12:00:00+05:30", op: "plan", line: { who: "", text: "2026-12-14" },
    check: (k) => {
      const plans: any[] = (k as any).planner.week.plans.list("2026-12-14", "2026-12-14");
      const fails: string[] = [];
      const day = plans.filter((p) => p.date === "2026-12-14");
      const bf = day.find((p) => p.meal.toLowerCase() === "breakfast");
      const lunch = day.find((p) => p.meal.toLowerCase() === "lunch");
      if (!bf) return ["no Breakfast planned on Monday 14 Dec"];
      const mine = bf.plates.find((p: any) => p.who === "son");
      const others = bf.plates.filter((p: any) => p.who !== "son");
      if (!mine) fails.push("Yash has no Breakfast plate");
      else {
        const family = new Set(others.flatMap((p: any) => p.dishes.map((d: string) => d.toLowerCase())));
        const extra = mine.dishes.filter((d: string) => !family.has(d.toLowerCase()) && !/fruit|banana|apple|almond|walnut|nut|orange|papaya|grape|melon|mango/i.test(d));
        if (family.size && extra.length) fails.push(`Yash's breakfast has dishes not in the family's: ${extra.join(", ")}`);
      }
      const lp = lunch?.plates.find((p: any) => p.who === "son");
      if (lp?.dishes.some((d: string) => /fruit|banana|apple|orange|papaya|grape|melon|mango/i.test(d))) fails.push(`fruit at Yash's lunch: ${lp.dishes.join(", ")}`);
      return fails;
    } },
);

// Changing one meal (Task 5): a removal takes the dish off every plate of that meal; the reply claims nothing the rows do not show.
// Run on the household after the dad cleanup (dadMerged): on the fixture as it is, "dad" is the legacy `father` node, the same man.
const SAT_LUNCH_REMOVED = [{ meal: "2026-12-12 Lunch", dish: "Egg curry" }, { meal: "2026-12-12 Lunch", dish: "Boiled eggs" }];
const saturdayLunchFixed = (k: Booted, r: unknown): string[] => {
  const fails: string[] = [];
  const lunch: any = (k as any).planner.week.plans.list("2026-12-12", "2026-12-12").find((m: any) => m.meal === "Lunch");
  if (!lunch) return ["no Saturday lunch saved"];
  const on = (re: RegExp) => lunch.plates.filter((p: any) => p.dishes.some((d: string) => re.test(d))).map((p: any) => p.who);
  if (on(/egg curry/i).length) fails.push(`egg curry still on ${on(/egg curry/i).join(", ")}`);
  if (on(/boiled egg/i).length) fails.push(`boiled eggs still on ${on(/boiled egg/i).join(", ")}`);
  const dad = lunch.plates.find((p: any) => p.who === "father-in-law");
  if (!dad?.dishes.some((d: string) => /steamed rice/i.test(d))) fails.push(`father-in-law has no steamed rice (${dad?.dishes.join(", ") ?? "no plate"})`);
  const packed = lunch.plates.filter((p: any) => p.packed).map((p: any) => p.who);
  if (packed.length) fails.push(`packed on a Saturday: ${packed.join(", ")}`);
  // The answer's changed meals are the rows (round 4: code words them from the saved plan, so nothing is claimed that is not saved).
  const said = ((r as any)?.changed ?? []).find((c: any) => c.date === "2026-12-12" && c.meal === "Lunch");
  if (said && said.to.join("|") !== lunch.dishes.join("|")) fails.push(`the answer says Saturday lunch is ${said.to.join(", ")}, the rows hold ${lunch.dishes.join(", ")}`);
  const stillOn = SAT_LUNCH_REMOVED.filter((x) => lunch.dishes.some((d: string) => d.toLowerCase() === x.dish.toLowerCase())).map((x) => x.dish);
  if (stillOn.length && !messageOf(r).includes("could not be taken off")) fails.push(`${stillOn.join(", ")} still on Saturday lunch and the answer does not say so`);
  if (!messageOf(r).trim()) fails.push("the answer says nothing");
  return fails;
};
CASES.push(
  { id: "cg-steamed-rice", family: "family-b", now: "2026-12-08T12:00:00+05:30", meals: [{ date: "2026-12-12", meal: "Lunch" }],
    line: { who: "Manish", relation: "husband", text: "just make steamed rice for dad on saturday. No need for egg curry and separate egg, since the satti soru already has egg in it." },
    prepare: dadMerged, check: saturdayLunchFixed },
  { id: "cg-clear-words", family: "family-b", now: "2026-12-08T12:00:00+05:30", meals: [{ date: "2026-12-12", meal: "Lunch" }],
    line: { who: "Manish", relation: "husband", text: "Saturday lunch: no egg curry and no boiled eggs for anyone, and steamed rice for dad." },
    prepare: dadMerged, check: saturdayLunchFixed },
);
// Fix round 1: a removal for one named person stays on their plate only; and Manish's words on the fixture as it is today (legacy
// `father` still there), checking the removals and the reply only (the rice may go on either dad entry before the cleanup).
const lunchOf = (k: Booted): any => (k as any).planner.week.plans.list("2026-12-12", "2026-12-12").find((m: any) => m.meal === "Lunch");
CASES.push(
  { id: "cg-no-egg-yash", family: "family-b", now: "2026-12-08T12:00:00+05:30", meals: [{ date: "2026-12-12", meal: "Lunch" }],
    line: { who: "Lata", relation: "self", text: "no boiled egg for Yash on Saturday lunch" },
    check: (k) => {
      const lunch = lunchOf(k);
      if (!lunch) return ["no Saturday lunch saved"];
      const fails: string[] = [], egg = (p: any) => p.dishes.some((d: string) => /boiled egg/i.test(d));
      const son = lunch.plates.find((p: any) => p.who === "son");
      if (!son) fails.push("Yash has no Saturday lunch plate");
      else if (egg(son)) fails.push(`Yash still has a boiled egg (${son.dishes.join(", ")})`);
      if (!lunch.plates.some((p: any) => p.who !== "son" && egg(p))) fails.push("no other plate kept its boiled eggs");
      return fails;
    } },
  { id: "cg-steamed-rice-legacy", family: "family-b", now: "2026-12-08T12:00:00+05:30", meals: [{ date: "2026-12-12", meal: "Lunch" }],
    line: { who: "Manish", relation: "husband", text: "just make steamed rice for dad on saturday. No need for egg curry and separate egg, since the satti soru already has egg in it." },
    check: (k, r) => saturdayLunchFixed(k, r).filter((f) => !f.startsWith("father-in-law has no steamed rice")) },
);
// Fix round 2: an ask never beats a hard need. father-in-law (after the dad cleanup) has the hard need "no eggs".
CASES.push(
  { id: "cg-ask-vs-allergy", family: "family-b", now: "2026-12-08T12:00:00+05:30", meals: [{ date: "2026-12-12", meal: "Lunch" }], prepare: dadMerged,
    line: { who: "Lata", relation: "self", text: "make egg curry for everyone at saturday lunch" },
    check: (k) => {
      const lunch = lunchOf(k);
      if (!lunch) return ["no Saturday lunch saved"];
      const fails: string[] = [], curry = (p: any) => p?.dishes.some((d: string) => /egg curry/i.test(d));
      const dad = lunch.plates.find((p: any) => p.who === "father-in-law");
      if (curry(dad)) fails.push(`father-in-law (no eggs, hard) has egg curry (${dad.dishes.join(", ")})`);
      const others = lunch.plates.filter((p: any) => p.who !== "father-in-law");
      const without = others.filter((p: any) => !curry(p)).map((p: any) => p.who);
      if (without.length) fails.push(`no egg curry on ${without.join(", ")}`);
      return fails;
    } },
);
// This time, from now on, or asked (Task 6): a standing need only when their words say every week; the line says which.
const fridayToo = (f: FamilyFixture): FamilyFixture => ({ ...f, plans: [...f.plans, ...f.plans.map((m) => ({ ...m, date: "2026-12-11" }))] });
const fixtureNeedIds = (): Set<string> => {
  const f = JSON.parse(require("fs").readFileSync(require("path").join(import.meta.dir, "family-b.json"), "utf8")) as FamilyFixture;
  return new Set(f.tree.flatMap((n: any) => (n.needs ?? []).map((x: any) => x.id)));
};
const newNeeds = (k: Booted) => treeOf(k).tree.flatMap((n) => n.needs.filter((x) => !fixtureNeedIds().has(x.id)).map((x) => ({ node: n.id, ...x })));
const choiceOf = (k: Booted) => (k as any).planner.week.households.load().setup.choice ?? null;
const thisTimeOnly = (day: string) => (k: Booted, r: unknown): string[] => {
  const fails: string[] = [];
  const added = newNeeds(k);
  if (added.length) fails.push(`a standing need was saved: ${added.map((n) => `${n.node}: ${n.text} (${n.days ?? "every day"})`).join("; ")}`);
  if (choiceOf(k)) fails.push(`asked instead of this time: ${choiceOf(k).question}`);
  if (!messageOf(r).includes(`Changed this ${day} only.`)) fails.push(`no "Changed this ${day} only." line: ${messageOf(r).slice(-200)}`);
  return fails;
};
CASES.push(
  { id: "cg-steamed-rice-keep", family: "family-b", now: "2026-12-08T12:00:00+05:30", meals: [{ date: "2026-12-12", meal: "Lunch" }], prepare: dadMerged,
    line: { who: "Manish", relation: "husband", text: "just make steamed rice for dad on saturday. No need for egg curry and separate egg, since the satti soru already has egg in it." },
    check: thisTimeOnly("Saturday") },
  { id: "gen-phulka-friday", family: "family-b", now: "2026-12-08T12:00:00+05:30", prepare: (f) => fridayToo(dadMerged(f)),
    line: { who: "Lata", relation: "self", text: "phulka with paneer on Friday" },
    check: thisTimeOnly("Friday") },
  { id: "gen-fridays-rolls", family: "family-b", now: "2026-12-08T12:00:00+05:30", prepare: (f) => fridayToo(dadMerged(f)),
    line: { who: "Lata", relation: "self", text: "Fridays are always rolls" },
    check: (k, r) => {
      const fails: string[] = [];
      const rolls = newNeeds(k).filter((n) => /roll/i.test(n.text));
      if (!rolls.length) fails.push("no standing need for rolls was saved");
      else if (!rolls.some((n) => /fri/i.test(n.days ?? ""))) fails.push(`the rolls need is not on Fridays: ${rolls.map((n) => n.days ?? "every day").join(", ")}`);
      if (choiceOf(k)) fails.push(`asked instead of saving: ${choiceOf(k).question}`);
      if (!messageOf(r).includes("Saved: every Friday from now on.")) fails.push(`no "Saved: every Friday from now on." line: ${messageOf(r).slice(-200)}`);
      return fails;
    } },
);

// Options on the dish list, rotated in (Task 7). The reel was shared first; the Butler named the dish; then Manish's line.
const REEL_CHAT = [
  { who: "Manish", relation: "husband", text: "https://www.instagram.com/reel/DRk8sattiSoru/" },
  { who: "Assistant", text: "That reel is Egg Satti Soru, a clay-pot egg rice. Want me to do anything with it?" },
];
/** family-b before the reel: no Satti Soru need of any kind (the live failure saved the option as a need, and the pairing). */
const beforeReel = (f: FamilyFixture): FamilyFixture => {
  const g = dadMerged(f);
  return { ...g, tree: g.tree.map((n: any) => ({ ...n, needs: n.needs.filter((x: any) => !/satti soru/i.test(x.text)) })),
    setup: { ...g.setup, chat: [...(g.setup.chat ?? []), ...REEL_CHAT] } };
};
const libraryRows = (k: Booted): any[] => k.kit.db.select().from(library).all();
const plain = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** One option row for a dish (by words in its key), with its days and frequency; failures when not. */
const optionRow = (k: Booted, dish: RegExp, day: string, meal: RegExp | null, said: string): string[] => {
  const rows = libraryRows(k).filter((r: any) => dish.test(r.key) && /^every:\d+d$/.test(r.frequency ?? ""));
  if (!rows.length) return [`no option row for ${dish} (library: ${libraryRows(k).map((r: any) => `${r.name}/${r.slot}/${r.frequency}`).join(", ") || "empty"})`];
  const r = rows[0], fails: string[] = [];
  const days: string[] = r.days ? JSON.parse(r.days) : [];
  if (!days.includes(day)) fails.push(`the option's days are ${JSON.stringify(days)}, not ${day}`);
  if (meal && !meal.test(r.slot)) fails.push(`the option is at ${r.slot}`);
  if (!r.said || !plain(said).includes(plain(r.said))) fails.push(`the option's words are not the family's: ${JSON.stringify(r.said)}`);
  return fails;
};
const needsNaming = (k: Booted, word: RegExp) => treeOf(k).tree.flatMap((n) => n.needs.filter((x) => word.test(x.text)).map((x) => `${n.id}: ${x.text}`));
/** Satti Soru on the dish list, as Manish's "Add this rice for Saturday lunch option" saved it (Task 7). */
const sattiOption = (k: Booted) => { addOption(k.kit.db, { dish: "Egg Satti Soru", meal: "Lunch", weekdays: ["Sat"], everyDays: null, said: "Add this rice for Saturday lunch option" }, "Manish"); };
/** What goes with Satti Soru, as Task 8 saves it from Manish's line: a household need with when. */
const SATTI_PAIRING = { id: "when-there-is-egg-satti-soru", text: "When there is Egg Satti Soru, no egg curry or boiled eggs, and steamed rice for Appa", meals: ["Lunch"],
  days: null, from: null, to: null, hard: false, scope: "plate", when: ["satti soru"], said: { quote: "since the satti soru already has egg in it", by: "Manish", on: "2026-12-08" } };
/** family-b after part 6: dad merged, no Satti Soru need but the pairing on the household (the option is seeded: sattiOption). */
const afterPart6 = (f: FamilyFixture): FamilyFixture => {
  const g = dadMerged(f);
  return { ...g, tree: g.tree.map((n: any) => ({ ...n, needs: [...n.needs.filter((x: any) => !/satti soru/i.test(x.text)), ...(n.id === "household" ? [SATTI_PAIRING] : [])] })) };
};
CASES.push(
  { id: "cg-satti-option", family: "family-b", now: "2026-12-08T12:00:00+05:30", meals: [{ date: "2026-12-12", meal: "Lunch" }], prepare: beforeReel,
    line: { who: "Manish", relation: "husband", text: "Add this rice for Saturday lunch option" },
    check: (k, r) => {
      const fails = optionRow(k, /satti soru/, "Sat", /lunch/i, "Add this rice for Saturday lunch option");
      const needs = [...needsNaming(k, /satti/i), ...newNeeds(k).filter((n) => /option|rice/i.test(n.text)).map((n) => `${n.node}: ${n.text}`)];
      if (needs.length) fails.push(`saved as a need: ${needs.join("; ")}`);
      if (!messageOf(r).includes("Added to your Saturday lunch options.")) fails.push(`no "Added to your Saturday lunch options." line: ${messageOf(r).slice(-200)}`);
      return fails;
    } },
  { id: "gen-khichdi-sometimes", family: "family-a", now: "2026-12-08T12:00:00+05:30",
    line: { who: "Jaya", relation: "self", text: "khichdi sometimes on Sundays" },
    check: (k, r) => {
      const fails = optionRow(k, /khichdi/, "Sun", null, "khichdi sometimes on Sundays");
      const needs = needsNaming(k, /khichdi/i);
      if (needs.length) fails.push(`saved as a need: ${needs.join("; ")}`);
      if (!/Added to your Sunday [a-z ]+ options\./.test(messageOf(r))) fails.push(`no "Added to your Sunday … options." line: ${messageOf(r).slice(-200)}`);
      return fails;
    } },
  // The state after part 6: Satti Soru on the dish list (not a need), the pairing on the household (a need with when, as Task 8
  // saves it), 12 Dec had it. Two weeks planned in turn: it is not on both Saturdays; where it comes, no egg curry or boiled
  // eggs, steamed rice for dad.
  { id: "cg-next-week", family: "family-b", now: "2026-12-13T12:00:00+05:30", op: "plan", line: { who: "Manish", text: "2026-12-14" },
    weeks: ["2026-12-14", "2026-12-21"],
    prepare: afterPart6, seed: sattiOption,
    check: (k) => {
      const lunches = ["2026-12-19", "2026-12-26"].map((d) => (k as any).planner.week.plans.list(d, d).find((m: any) => m.meal === "Lunch"));
      const fails: string[] = [];
      const satti = (m: any) => !!m && m.dishes.some((x: string) => /satti soru/i.test(x));
      if (lunches.every(satti)) fails.push("Satti Soru on both Saturdays");
      if (!lunches.some(satti)) fails.push("Satti Soru on neither Saturday (it is due on the 26th)");
      for (const m of lunches.filter(satti)) {
        const eggy = m.plates.filter((p: any) => p.dishes.some((x: string) => /egg curry|boiled egg/i.test(x))).map((p: any) => p.who);
        if (eggy.length) fails.push(`${m.date}: egg curry or boiled eggs beside Satti Soru on ${eggy.join(", ")}`);
        const dad = m.plates.find((p: any) => p.who === "father-in-law");
        if (!dad?.dishes.some((x: string) => /steamed rice/i.test(x))) fails.push(`${m.date}: father-in-law has no steamed rice (${dad?.dishes.join(", ") ?? "no plate"})`);
      }
      return fails;
    } },
);

// Pairings and saved rules (Task 8). Manish's line after the option was added: what goes with Satti Soru is saved with the dish (a
// need with when), or asked about ("every time Egg Satti Soru is made?"); never a standing need of the day.
const MANISH_SATURDAY = "just make steamed rice for dad on saturday. No need for egg curry and separate egg, since the satti soru already has egg in it.";
const pairsSatti = (x: any) => (x?.when ?? []).some((w: string) => /satti soru/i.test(w));
CASES.push(
  { id: "cg-pairing", family: "family-b", now: "2026-12-08T12:00:00+05:30", meals: [{ date: "2026-12-12", meal: "Lunch" }], prepare: beforeReel, seed: sattiOption,
    line: { who: "Manish", relation: "husband", text: MANISH_SATURDAY },
    check: (k, r) => {
      const fails: string[] = [];
      const saved = newNeeds(k).filter(pairsSatti);
      const choice = choiceOf(k);
      const asked = !!choice && pairsSatti(choice.need) && choice.options?.[1] === "Every time";
      if (!saved.length && !asked) fails.push(`no pairing saved or asked (needs: ${newNeeds(k).map((n) => `${n.node}: ${n.text} ${JSON.stringify(n.when ?? [])}`).join("; ") || "none"}; choice: ${choice ? `${choice.question} ${JSON.stringify(choice.need)}` : "none"})`);
      const other = newNeeds(k).filter((n) => !pairsSatti(n));
      if (other.length) fails.push(`a standing need was saved: ${other.map((n) => `${n.node}: ${n.text} (${n.days ?? "every day"})`).join("; ")}`);
      if (saved.length && !messageOf(r).includes("Saved: whenever Egg Satti Soru is made")) fails.push(`saved, but no "Saved: whenever Egg Satti Soru is made" line: ${messageOf(r).slice(-200)}`);
      if (saved.some((n) => n.days)) fails.push(`the pairing holds only on ${saved.map((n) => n.days).join(", ")}`);
      const quotes = [...saved.map((n) => n.said?.quote ?? ""), ...(asked ? [choice.need.said?.quote ?? ""] : [])];
      if (quotes.some((q) => !q || !plain(MANISH_SATURDAY).includes(plain(q)))) fails.push(`the pairing's words are not Manish's: ${JSON.stringify(quotes)}`);
      return fails;
    } },
  { id: "cg-saturday-rules", family: "family-b", now: "2026-12-08T12:00:00+05:30", prepare: afterPart6, seed: sattiOption,
    line: { who: "Manish", relation: "husband", text: "what have you saved for Saturdays?" },
    check: (k, r) => {
      const fails: string[] = [], msg = messageOf(r);
      if (!msg.includes("Saved for Saturdays:")) fails.push(`no "Saved for Saturdays:" list: ${msg.slice(0, 300)}`);
      if (!msg.includes('Egg Satti Soru, an option for Saturday lunch: "Add this rice for Saturday lunch option"')) fails.push("the Satti Soru option is not listed with Manish's words");
      if (!msg.includes(`${SATTI_PAIRING.text}: "${SATTI_PAIRING.said.quote}"`)) fails.push("the pairing is not listed with Manish's words");
      if (!msg.trim().endsWith("Say which to remove.")) fails.push(`the list does not end "Say which to remove.": ${msg.slice(-120)}`);
      const pending = (k as any).planner.week.households.load().setup.rules;
      if (!pending?.items?.length) fails.push("the list is not kept for a removal");
      if (newNeeds(k).some((n) => n.id !== SATTI_PAIRING.id)) fails.push(`a need was saved: ${newNeeds(k).filter((n) => n.id !== SATTI_PAIRING.id).map((n) => n.text).join("; ")}`);
      return fails;
    } },
);

// Fix round 1: a pending list of saved rules (as "what have you saved for Saturdays?" left it) takes only a line that is just a
// pick. "remove 2" removes item 2 and nothing else; "drop 2 rotis from dinner" is read as a change to dinner and removes nothing.
const SAT_RULES = { weekday: "Saturday", meal: null };
/** The list as it was sent in this run, by its lines (each run seeds it again). */
let listedLabels: string[] = [];
const withRulesListed = (k: Booted) => {
  sattiOption(k);
  const s = k.planner.week.households.load();
  const items = savedRules(s.household, listOptions(k.kit.db), SAT_RULES);
  listedLabels = items.map((x) => x.label);
  k.planner.week.households.save({ ...s, setup: { ...s.setup, rules: { items, asked: "2026-12-08T06:00:00.000Z" } } }, "fixture");
};
const rulesLeft = (k: Booted) => savedRules(treeOf(k), listOptions(k.kit.db), SAT_RULES).map((x) => x.label);
CASES.push(
  { id: "cg-remove-pick", family: "family-b", now: "2026-12-08T12:00:00+05:30", prepare: afterPart6, seed: withRulesListed,
    line: { who: "Manish", relation: "husband", text: "remove 2" },
    check: (k, r) => {
      const fails: string[] = [];
      const left = rulesLeft(k), two = listedLabels[1];
      if (!two) return [`the list has no item 2: ${listedLabels.join(" | ")}`];
      if (left.includes(two)) fails.push(`item 2 (${two}) is still saved`);
      const others = listedLabels.filter((x) => x !== two);
      if (JSON.stringify(left) !== JSON.stringify(others)) fails.push(`expected every other item kept: ${left.join(" | ")}`);
      if (!messageOf(r).startsWith("Removed: ")) fails.push(`the reply is not the removal line: ${messageOf(r)}`);
      if ((k as any).planner.week.households.load().setup.rules) fails.push("the list is still pending");
      return fails;
    } },
  { id: "cg-remove-not-pick", family: "family-b", now: "2026-12-12T10:00:00+05:30", meals: [{ date: "2026-12-12", meal: "Dinner" }], prepare: afterPart6, seed: withRulesListed,
    line: { who: "Manish", relation: "husband", text: "drop 2 rotis from dinner" },
    check: (k, r) => {
      const fails: string[] = [];
      const f = afterPart6(JSON.parse(require("fs").readFileSync(require("path").join(import.meta.dir, "family-b.json"), "utf8")));
      const left = rulesLeft(k);
      if (JSON.stringify(left) !== JSON.stringify(listedLabels)) fails.push(`a rule was removed or changed: ${listedLabels.filter((x) => !left.includes(x)).join(" | ")}`);
      if (/^(Removed|Which one)/.test(messageOf(r))) fails.push(`taken as a pick: ${messageOf(r)}`);
      if ((k as any).planner.week.households.load().setup.rules) fails.push("the list is still pending");
      const dinner = (k as any).planner.week.plans.list("2026-12-12", "2026-12-12").find((m: any) => m.meal === "Dinner");
      const was = f.plans.find((m) => m.date === "2026-12-12" && m.meal === "Dinner");
      if (JSON.stringify(dinner?.plates) === JSON.stringify(was?.plates) && JSON.stringify(dinner?.dishes) === JSON.stringify(was?.dishes))
        fails.push(`Saturday dinner was not changed (read as no plan change): ${messageOf(r).slice(0, 200)}`);
      return fails;
    } },
);

// Task 10: grocery accounts, every planning adult connects their own.
// family-c (cut down: Esha, Sameer, the first week planned, no feedback yet). A snack question is no feedback on the plan: the
// grocery question waits for real feedback, and the Butler is never told to ask it.
CASES.push({ id: "lh-snack-not-feedback", family: "family-c", now: "2026-12-08T12:00:00+05:30",
  line: { who: "Esha", text: "Tell me some healthy snack i can take while going for movie" },
  check: (k, r) => {
    const fails: string[] = [], setup = k.planner.week.households.load().setup;
    if (setup.feedbackAt) fails.push("the snack question was taken as feedback on the first plan");
    if (setup.grocery?.askedAt || String((r as any)?.focus ?? "").includes(GROCERY_DUE)) fails.push("the grocery question came after a snack question");
    if (/which apps/i.test(String((r as any)?.focus ?? "")) && !/never ask it yourself/.test(String((r as any)?.focus ?? ""))) fails.push("the focus tells the Butler to ask about grocery apps");
    return fails;
  } });

// family-a after the grocery step: Zepto named and connected by Jaya (a house-level connection from before they were kept per
// person: the owner's), prod's relation ids (Navi is "husband"), no travel or class quotes. The planner's routine already sent its
// own ask into the Family group, "Navi, Jaya's Zepto is connected. …" (owner, 9 Dec). Navi says yes there: the Butler is told to
// start his sign-in itself with its connector hand-off (Flock sends it to his chat), never through the Flock Assistant.
const hbAfterGrocery = (f: FamilyFixture): FamilyFixture => ({ ...f,
  tree: f.tree.filter((n) => n.id !== "wife").map((n) => (n.id === "naveen" ? { ...n, id: "husband", name: "Navi" } : n.kind === "person" ? { ...n, about: [] } : n)),
  // The runner relays as agent "meal-agent", the Family group's Butler; the planner's routine sent the ask at 11:30.
  setup: { ...f.setup, answered: [...f.setup.answered, "connectLater"], chat: [], read: [], grocery: { writers: { "agent:meal-agent": "" }, offered: { husband: "2026-12-08T06:00:00.000Z" } } } });
const zeptoByJaya = (k: Booted) => {
  k.kit.db.insert(_settings).values({ key: "grocery_app", value: JSON.stringify("zepto"), updated_by: "fixture" } as never).run();
  k.kit.db.update(house).set({ connected_apps: JSON.stringify(["zepto"]) }).where(eq(house.id, getHouse(k.kit.db).id)).run();
};
CASES.push({ id: "hb-navi-own-zepto", family: "family-a", now: "2026-12-08T12:00:00+05:30", prepare: hbAfterGrocery, seed: zeptoByJaya,
  line: { who: "Navi", relation: "husband", text: "Yes, connect mine too", id: `${Date.parse("2026-12-08T06:20:00Z")}-navi` },
  check: (k, r) => {
    const fails: string[] = [], focus = String((r as any)?.focus ?? ""), setup = k.planner.week.households.load().setup;
    if (!setup.grocery?.replied?.husband) fails.push("Navi's yes was not taken as his answer");
    if (setup.grocery?.declined?.includes("husband")) fails.push("Navi was declined on his yes");
    if (setup.grocery?.offered?.self) fails.push("Jaya was offered");
    if (!focus.includes('POST /api/internal/connector-handoffs with { reason, target: { skillId: "zepto-mcp", anotherAccount: true } }')) fails.push("the focus does not name the hand-off for his own new Zepto account");
    if (!focus.includes("Never delegate this to the Flock Assistant")) fails.push("the focus does not forbid delegating the sign-in");
    if (!focus.includes(`"Sent you the Zepto sign-in in your chat with me."`)) fails.push("the group's one line is missing");
    if (/Want to connect your own/.test(focus) || messageOf(r).includes("connect your own")) fails.push("the ask was made again");
    return fails;
  } });


// Task 11: one person's own easy dish by default; the family can ask for one meal for all (owner, 9 Dec). family-b as it is
// (nothing saved: the default). Lata says they eat one meal together: saved on the routine with her words, said in code's line,
// never also a need or a routine word.
const ONE_MEAL = "we all eat the same food, don't make a separate dish for anyone";
CASES.push({ id: "gen-one-meal-pref", family: "family-b", now: "2026-12-08T12:00:00+05:30",
  line: { who: "Lata", relation: "self", text: ONE_MEAL },
  check: (k, r) => {
    const fails: string[] = [], h = treeOf(k), msg = messageOf(r);
    if (!h.routine.oneMeal) fails.push("one meal for everyone was not saved");
    else if (!plain(ONE_MEAL).includes(plain(h.routine.oneMeal.said?.quote ?? "")) || !plain(h.routine.oneMeal.said?.quote ?? "")) fails.push(`the saved words are not Lata's: ${JSON.stringify(h.routine.oneMeal.said)}`);
    if (!msg.includes(ONE_MEAL_ON_LINE)) fails.push(`no "${ONE_MEAL_ON_LINE}" line: ${msg.slice(-200)}`);
    if (newNeeds(k).length) fails.push(`a need was saved: ${newNeeds(k).map((n) => `${n.node}: ${n.text}`).join("; ")}`);
    if (h.routine.words.some((w) => /same|separate/i.test(w))) fails.push(`saved as a routine word: ${h.routine.words.join(" | ")}`);
    return fails;
  } });

// Task 12: hard needs checked against what a dish contains (owner, 9 Dec). family-b with dad merged (father-in-law: "No eggs or
// mushrooms", hard) and no Satti Soru need; plain "Satti Soru" (no "egg" in its name) on the Saturday lunch options. Manish says it
// has egg: saved on the dish with his words, said in code's line, never a need; the next week's plan brings Satti Soru in on
// Saturday (an option due) and keeps it off dad's plate.
const SATTI_EGG = "satti soru has egg in it";
const noSattiNeeds = (f: FamilyFixture): FamilyFixture => {
  const g = dadMerged(f);
  return { ...g, tree: g.tree.map((n: any) => ({ ...n, needs: n.needs.filter((x: any) => !/satti soru/i.test(x.text)) })) };
};
CASES.push({ id: "cg-satti-has-egg", family: "family-b", now: "2026-12-13T12:00:00+05:30", prepare: noSattiNeeds,
  seed: (k) => { addOption(k.kit.db, { dish: "Satti Soru", meal: "Lunch", weekdays: ["Sat"], everyDays: null, said: "Add this rice for Saturday lunch option" }, "Manish"); },
  line: { who: "Manish", relation: "husband", text: SATTI_EGG }, then: ["2026-12-14"],
  check: (k, r) => {
    const fails: string[] = [];
    const rows = libraryRows(k).filter((x: any) => x.key === "satti soru");
    const read = (() => { try { return JSON.parse(rows[0]?.contains_read ?? "null"); } catch { return null; } })();
    const has = (() => { try { return JSON.parse(rows[0]?.contains ?? "[]"); } catch { return []; } })();
    if (!rows.length) fails.push("no Satti Soru row");
    else {
      if (!has.includes("egg")) fails.push(`Satti Soru's contents have no egg: ${rows[0].contains}`);
      if (read?.from !== "family") fails.push(`Satti Soru's contents are not the family's: ${rows[0].contains_read}`);
      else if (!read.quote || !plain(SATTI_EGG).includes(plain(read.quote))) fails.push(`the saved words are not Manish's: ${JSON.stringify(read.quote)}`);
    }
    if (!messageOf(r).includes("Saved: Satti Soru has egg in it.")) fails.push(`no "Saved: Satti Soru has egg in it." line: ${messageOf(r).slice(-200)}`);
    const needs = newNeeds(k).filter((n) => /satti|egg/i.test(n.text));
    if (needs.length) fails.push(`saved as a need: ${needs.map((n) => `${n.node}: ${n.text}`).join("; ")}`);
    const sat = (k as any).planner.week.plans.list("2026-12-19", "2026-12-19").find((m: any) => m.meal === "Lunch");
    // Satti Soru comes in (by whatever name the planner gives it there, "Egg Satti Soru" too), and nothing on dad's plate has egg
    // by its name or by what the dish book now says it contains (a variant for him, "Veg Satti Soru", is read on its own).
    const satti = (p: any) => p.dishes.some((x: string) => /satti soru/i.test(x));
    const eggy = (x: string) => (/\begg/i.test(x) && !/eggless|egg-free/i.test(x)) || containsFood(dishContents(k.kit.db, x)?.contains ?? [], ["egg"]);
    if (!sat) fails.push("no Saturday 19 Dec lunch planned");
    else {
      if (!sat.plates.some(satti)) fails.push(`Satti Soru (an option due) is on no plate of Saturday lunch: ${sat.dishes.join(", ")}`);
      const dad = sat.plates.find((p: any) => p.who === "father-in-law");
      if (dad?.dishes.some(eggy)) fails.push(`father-in-law (no eggs, hard) has egg: ${dad.dishes.filter(eggy).join(", ")} (contents ${dad.dishes.map((x: string) => `${x}: ${JSON.stringify(dishContents(k.kit.db, x))}`).join("; ")})`);
    }
    return fails;
  } });

// The three open replay failures, as plan cases on the build set's rule shapes (anonymised: family A's child, family B's box,
// family C's lunches and dinners). Each case adds the rule as a shape or a slot fill to the fixture, which predates them.
/** What the check still flags on the plans as saved, as text lines (no locked meal, nothing asked in this message). */
const flagged = (k: Booted, only?: (need: string) => boolean, from = "2026-12-14", to = "2026-12-20"): string[] => {
  const h = treeOf(k);
  // The week the case plans only (Task 9: the fixture's own earlier week, never re-planned, was flagged too).
  const meals: any[] = (k as any).planner.week.plans.list(from, to);
  return checkPlan(meals, h, { locked: new Set() }).filter((p) => !only || only(p.need)).map((p) => p.text);
};
const SAID = { quote: "", by: null, on: null };
const withNeed = (node: string, need: any) => (f: FamilyFixture): FamilyFixture =>
  ({ ...f, tree: f.tree.map((n: any) => (n.id === node ? { ...n, needs: [...n.needs, { said: SAID, scope: "plate", days: null, ...need }] } : n)) });
const withFill = (slot: string, patch: any) => (f: FamilyFixture): FamilyFixture =>
  ({ ...f, routine: { ...f.routine, meals: f.routine.meals.map((m: any) => (m.name === slot ? { ...m, ...patch } : m)) } });
CASES.push(
  // The child's weekday lunch is two plain parathas: the count reads right on the plate (not two plates of two, not one).
  { id: "a-lunch-two-parathas", family: "family-b", now: "2026-12-08T12:00:00+05:30", op: "plan", line: { who: "", text: "2026-12-14" },
    prepare: withNeed("son", { id: "shape-two-parathas", text: "two plain parathas for his lunch", meals: ["Lunch"], hard: true, shape: { include: [{ dish: "plain paratha" }], count: 2 } }),
    check: (k) => {
      const fails: string[] = [];
      const lunches: any[] = (k as any).planner.week.plans.list("2026-12-14", "2026-12-18").filter((m: any) => m.meal === "Lunch" && m.status === "cook");
      if (!lunches.length) return ["no weekday lunch planned"];
      for (const m of lunches) {
        const plate = m.plates.find((p: any) => p.who === "son");
        if (!plate) { fails.push(`${m.date}: the child has no lunch plate`); continue; }
        const n = plate.dishes.filter((d: string) => matches(d, { dish: "plain paratha" })).reduce((a: number, d: string) => a + dishCount(d), 0);
        if (n !== 2) fails.push(`${m.date}: ${n} plain parathas on the child's plate (${plate.dishes.join(", ")})`);
      }
      return [...fails, ...flagged(k, (id) => id === "shape-two-parathas")];
    } },
  // The snack box's items: a weekday box always has fruit, and the check finds nothing on its list.
  { id: "b-box-items", family: "family-a", now: "2026-12-08T12:00:00+05:30", op: "plan", line: { who: "", text: "2026-12-14" },
    prepare: withFill("Snack", { for: ["son"], fill: { always: [{ kind: "Fruit" }] } }),
    check: (k) => {
      const fails: string[] = [];
      const boxes: any[] = (k as any).planner.week.plans.list("2026-12-14", "2026-12-18").filter((m: any) => m.meal === "Snack" && m.status === "cook");
      if (!boxes.length) return ["no weekday snack box planned"];
      for (const m of boxes) {
        const plate = m.plates.find((p: any) => p.who === "son");
        if (!plate?.dishes.some((d: string) => matches(d, { kind: "Fruit" }))) fails.push(`${m.date}: no fruit in the child's box (${plate?.dishes.join(", ") ?? "no plate"})`);
      }
      return [...fails, ...flagged(k, (id) => id.startsWith("fill:"))];
    } },
  // A week planned on a household with firm lunch and dinner lists ends with nothing the check still finds: no failed check kept.
  { id: "c-no-kept-fail", family: "family-c", now: "2026-12-08T12:00:00+05:30", op: "plan", line: { who: "", text: "2026-12-14" },
    prepare: (f) => withFill("Dinner", { fill: { always: [{ kind: "Dal" }, { kind: "Sabzi" }, { kind: "Roti" }] } })(withFill("Lunch", { fill: { always: [{ kind: "Sabzi" }, { kind: "Roti" }] } })(f)),
    check: (k) => {
      const meals: any[] = (k as any).planner.week.plans.list("2026-12-14", "2026-12-20");
      if (!meals.length) return ["no week planned"];
      return flagged(k);
    } },
);
