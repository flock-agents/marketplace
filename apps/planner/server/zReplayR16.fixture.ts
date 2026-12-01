// Round 16 replays of live runs: a runner that records every step (the saved plan before and after, the meals it changed, its
// message, the loop's invariants) and generic checks of a step or a saved week, each a list of what is wrong (empty: right).
// No household names here: a test names its own people and dishes.
import { appendFileSync } from "node:fs";
import { doublePlatesOf } from "./route/checks";
import { addDays, weekdayLong } from "./dates";
import type { Db } from "./family";
import { changedMeals, loopsOf } from "./makePlan";
import { callsSince, modelStats, type ModelCall } from "./model";
import { catalogDishId, isBaseDish, matchDish } from "./kinds";
import { doublePlates, plateOf, replayModel, sameDayRepeats, stepProblems, type FeedbackAnswers, type LoggedRead } from "./replay.fixture";
import { listLibrary, listSlotDays, type SlotDay, type SlotDish } from "./slotStore";
import { boot } from "./testkit";

export type StepKind = "update" | "plan" | "feedback";
/** One step of a replay: what it was, its message, the loop's invariants, the saved plan around it, the meals it changed and the
 *  meals it was asked about (`named`, "2026-12-02|lunch"; set for an edit). */
export type ReplayStep = { name: string; kind: StepKind; message: string; problems: string[]; before: SlotDay[]; after: SlotDay[];
  changed: string[]; named?: string[];
  /** The model calls the step made, by purpose (a joint call counted once, by its own purpose). */ calls: Record<string, number>;
  /** The same calls by tier. */ tiers: Record<string, number> };
export type StepOpts = { named?: string[] };

/** `date|slot` as changedMeals keys a meal. */
export const mealKey = (date: string, slot: string) => `${date}|${slot.toLowerCase()}`;
const keyOf = (d: SlotDay) => mealKey(d.date!, d.slot);
const familyDishes = (d: SlotDay) => d.dishes.filter((x) => !x.for_people.length);
const names = (xs: SlotDish[]) => xs.map((x) => x.dish);

/** Replays a run: boots the planner on the fake model of its read log, then the script calls `step` for each family message. */
export async function runReplay(o: { reads: LoggedRead[]; feedback: FeedbackAnswers; household: unknown; start: () => Date;
  /** The plans of action of feedback messages, by their words (none: the fake's one point). */ plans?: Record<string, unknown>;
  /** The run's own answers to some model calls, put in front of the fake (a judgement the run logged). */ wrap?: (m: ModelCall) => ModelCall },
  script: (r: { step: (name: string, kind: StepKind, when: () => Date, payload: object, opts?: StepOpts) => Promise<any>; shown: (date: string, slot: string) => string[];
    /** The booted planner (a replay that puts meals as the run showed them). */ k: Awaited<ReturnType<typeof boot>> }) => Promise<void>) {
  let now = o.start;
  const f = replayModel(o.reads, o.feedback, o.plans);
  const k = await boot({ model: o.wrap ? o.wrap(f.model) : f.model, now: () => now(), household: async () => o.household });
  const steps: ReplayStep[] = [];
  const errors: string[] = [];
  const step = async (name: string, kind: StepKind, when: () => Date, payload: object, opts: StepOpts = {}) => {
    now = when;
    const before = listSlotDays(k.kit.db, {}), runsBefore = loopsOf(k.kit.db).length, callsBefore = { ...modelStats.byPurpose }, tiersBefore = { ...modelStats.byTier };
    let r: any;
    try { r = await k.op(kind, payload); } catch (e) { errors.push(`${name}: ${(e as Error).message}`); }
    const calls = callsSince(callsBefore), tiers = callsSince(tiersBefore, modelStats.byTier);
    const message = String(r?.message ?? "");
    const after = listSlotDays(k.kit.db, {});
    steps.push({ name, kind, message, before, after, changed: [...changedMeals(before, after)], ...(opts.named ? { named: opts.named } : {}), calls, tiers,
      problems: stepProblems(k.kit.db, { runsBefore, before, message, household: o.household }) });
    return r;
  };
  /** A meal's dishes for everyone in the replayed plan (what a swap names, read just before it is said). */
  const shown = (date: string, slot: string) => familyDishes(listSlotDays(k.kit.db, { from: date, to: date }).find((d) => d.slot === slot) ?? { dishes: [] } as unknown as SlotDay).map((x) => x.dish);
  await script({ step, shown, k });
  if (process.env.R16_DUMP) Bun.write(process.env.R16_DUMP, steps.map((s) => `=== ${s.name} [${s.kind}] changed ${s.changed.length}: ${s.changed.join(" ")}\n${s.message}`).join("\n\n"));
  if (process.env.CALLS_DUMP) appendFileSync(process.env.CALLS_DUMP, steps.map((s) => `${JSON.stringify({ step: s.name, kind: s.kind, total: callCount(s), calls: s.calls, tiers: s.tiers, changed: s.changed, message: s.message, problems: s.problems,
    plan: s.after.filter((d) => d.date).map((d) => `${d.date} ${d.slot}: ${d.dishes.map((x) => `${x.dish}${x.for_people.length ? ` (${x.for_people.join("+")})` : ""}`).join(", ")}`) })}\n`).join(""));
  return { k, steps, f, errors, reads: o.reads, week: (from: string, to: string) => listSlotDays(k.kit.db, { from, to }) };
}

/** How many model calls a step made. */
export const callCount = (s: Pick<ReplayStep, "calls">): number => Object.values(s.calls).reduce((a, b) => a + b, 0);

/** A step's findings, each prefixed by its step's name. */
export const perStep = (steps: ReplayStep[], check: (s: ReplayStep) => string[]) => steps.flatMap((s) => check(s).map((x) => `${s.name}: ${x}`));

/** An edit that changed meals it was not asked about. */
export const outsideNamed = (s: ReplayStep): string[] => (s.named ? s.changed.filter((x) => !s.named!.includes(x)) : []);

/** Words of a dish name that say what it is made of, not how ("bhindi" of "Bhindi sabzi"). */
const GENERIC = new Set(["sabzi", "sabji", "subzi", "curry", "dal", "masala", "dry", "fry", "rice", "sambar", "poriyal", "thoran", "bhaji", "gravy",
  "mixed", "vegetable", "veg", "plain", "steamed", "light", "simple", "with", "and", "ki", "ka"]);
const coreWords = (n: string) => n.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2 && !GENERIC.has(w));
/** A dish at two home meals of a day, on the days the step changed: one catalog dish (sameDayRepeats), or two names of one
 *  vegetable or pulse ("Bhindi sabzi" at lunch, "Bhindi" at dinner). Staples and sides are left out. */
export function repeatsOnChangedDays(db: Db, s: ReplayStep): string[] {
  const days = new Set(s.changed.map((x) => x.split("|")[0]));
  const week = s.after.filter((d) => days.has(d.date ?? "") && !d.skip);
  const byName = [...days].flatMap((date) => {
    const meals = week.filter((d) => d.date === date && !/tiffin|box/i.test(d.slot));
    const seen = new Map<string, string>();
    const out: string[] = [];
    for (const d of meals) for (const x of d.dishes.filter((y) => !isBaseDish(y.dish) && !/curd|raita|chutney|pickle|papad|salad/i.test(y.dish)))
      for (const w of new Set(coreWords(x.dish))) {
        const was = seen.get(w);
        if (was && !was.startsWith(`${d.slot}:`)) out.push(`${date}: ${was.split(":")[1]} (${was.split(":")[0]}) and ${x.dish} (${d.slot})`);
        else if (!was) seen.set(w, `${d.slot}:${x.dish}`);
      }
    return out;
  });
  return [...new Set([...sameDayRepeats(db, week), ...byName])];
}

const isDal = (n: string) => matchDish(n)?.kind === "Dal" || /\bdal\b/i.test(n);
/** A person whose plate at a meal the step changed had a bread or rice and now holds no base, only a dal. */
export function staplesLost(s: ReplayStep): string[] {
  const was = new Map(s.before.filter((d) => d.date).map((d) => [keyOf(d), d]));
  return s.after.filter((d) => d.date && s.changed.includes(keyOf(d))).flatMap((d) => d.people.flatMap((p) => {
    const b = was.get(keyOf(d)), before = b ? names(plateOf(b, p)) : [], after = names(plateOf(d, p));
    return before.some(isBaseDish) && !after.some(isBaseDish) && after.some(isDal) ? [`${keyOf(d)} ${p}: [${before.join(", ")}] -> [${after.join(", ")}]`] : [];
  }));
}

/** A meal the step changed that had more than one dish and now has one. */
export function reducedToOne(s: ReplayStep): string[] {
  const was = new Map(s.before.filter((d) => d.date).map((d) => [keyOf(d), d]));
  return s.after.filter((d) => d.date && s.changed.includes(keyOf(d)) && !d.skip).flatMap((d) => {
    const b = was.get(keyOf(d));
    return b && familyDishes(b).length > 1 && familyDishes(d).length === 1 ? [`${keyOf(d)}: [${names(familyDishes(b)).join(", ")}] -> [${names(familyDishes(d)).join(", ")}]`] : [];
  });
}

/** An edit that re-planned `max` meals or more. */
export const bigReplan = (s: ReplayStep, max = 10): string[] => (s.changed.length >= max ? [`${s.changed.length} meals changed: ${s.changed.join(", ")}`] : []);

const mondayOf = (date: string) => addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
/** A person eating a dish (matched by `dish`) more than `max` times in one Monday-to-Sunday week. */
export function tooOften(week: SlotDay[], dish: RegExp, max: number): string[] {
  const seen = new Map<string, string[]>();
  for (const d of week.filter((x) => x.date && !x.skip)) for (const p of d.people) {
    if (!plateOf(d, p).some((x) => dish.test(x.dish))) continue;
    const k = `${p} week of ${mondayOf(d.date!)}`;
    seen.set(k, [...(seen.get(k) ?? []), keyOf(d)]);
  }
  return [...seen].filter(([, at]) => at.length > max).map(([k, at]) => `${k}: ${at.length} times (${at.join(", ")})`);
}

/** How many meals between two dates (inclusive) hold a dish matched by `dish`. */
export const mealsWith = (week: SlotDay[], dish: RegExp, from: string, to: string): string[] =>
  week.filter((d) => d.date && d.date >= from && d.date <= to && !d.skip && d.dishes.some((x) => dish.test(x.dish))).map(keyOf);

/** Minutes said in a text ("about 3 hours", "2h30", "200 minutes"); the largest. */
export function minutesIn(text: string): number {
  let most = 0;
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\s*(\d{1,2})?\b|(\d+)\s*min(?:ute)?s?\b/gi)) {
    const n = m[3] ? Number(m[3]) : Number(m[1]) * 60 + Number(m[2] ?? 0);
    most = Math.max(most, n);
  }
  return most;
}
/** A message line or saved note saying `min` minutes of cooking or more (an everyday meal's visit: 3h is no weekday cook). */
export function longCooking(message: string, week: SlotDay[], min = 180): string[] {
  const notes = week.flatMap((d) => [d.note, ...d.dishes.map((x) => x.note)].filter((n): n is string => !!n).map((n) => `${keyOf(d)} note: ${n}`));
  return [...message.split("\n"), ...notes].filter((l) => /cook|visit|work|minutes|hour/i.test(l) && minutesIn(l) >= min);
}

const isPlainRice = (n: string) => (matchDish(n)?.kind === "Rice" && isBaseDish(n)) || /^(?:steamed |plain |white )?rice$|^chawal$/i.test(n.trim());
/** A plate holding two rice dishes ("Rajma, Steamed rice, Rice"). */
export function twoRice(week: SlotDay[]): string[] {
  return week.filter((d) => d.date).flatMap((d) => d.people.flatMap((p) => {
    const rice = names(plateOf(d, p)).filter(isPlainRice);
    return rice.length > 1 ? [`${keyOf(d)} ${p}: ${rice.join(", ")}`] : [];
  }));
}

const words = (n: string) => n.toLowerCase().split(/[^a-z]+/).filter(Boolean);
const sameDish = (a: string, b: string) => catalogDishId(a) === catalogDishId(b) || words(a).every((w) => words(b).includes(w)) || words(b).every((w) => words(a).includes(w));
/** A person's own dish that is also a dish for everyone at that meal (they would get it twice: "Oats porridge" and their
 *  "Oats"; "Steamed rice" and "Rice"). Their own dish beside the family's of its kind (ragi dosa beside dosa) is fine. */
export function ownAlsoFamily(db: Db, week: SlotDay[]): string[] {
  return doublePlatesOf(db, week.filter((d) => d.date));
}

/** An asked change not shown in the reply: a line naming its day and meal with the dish. */
export function notShown(message: string, asks: { date: string; slot: string; dish: string }[]): string[] {
  const lines = message.toLowerCase().split("\n");
  return asks.filter((a) => !lines.some((l) => l.includes(`${weekdayLong(a.date).toLowerCase()} ${a.slot.toLowerCase()}`) && l.includes(a.dish.toLowerCase())))
    .map((a) => `${weekdayLong(a.date)} ${a.slot} with ${a.dish} not in the reply`);
}

/** A reply that changed meals and still asks which day and meal. */
export const askedWhenDone = (s: ReplayStep): string[] =>
  s.changed.length && /which (?:day|meal)|what day and (?:which )?meal/i.test(s.message) ? [`changed ${s.changed.join(", ")} and asked: ${s.message.split("\n").find((l) => /which (?:day|meal)|what day/i.test(l))}`] : [];

/** A person at a meal set by hand (`keys`) without the dish (`dish`) their plate has at that meal on the other days. */
export function ownDishMissing(week: SlotDay[], who: string, dish: RegExp, keys: string[]): string[] {
  return week.filter((d) => d.date && keys.includes(keyOf(d)) && d.people.includes(who) && !d.skip).flatMap((d) => {
    const usual = week.some((o) => o !== d && o.slot === d.slot && plateOf(o, who).some((x) => dish.test(x.dish)));
    return usual && !plateOf(d, who).some((x) => dish.test(x.dish)) ? [`${keyOf(d)} ${who}: [${names(plateOf(d, who)).join(", ")}]`] : [];
  });
}

/** The dish names a note can name: the household's library and the week's dishes, of two words or more ("moong dal"). */
const dishNames = (db: Db, week: SlotDay[]) => [...new Set([...listLibrary(db).map((x) => x.name), ...week.flatMap((d) => d.dishes.map((x) => x.dish))]
  .filter((n) => words(n).length > 1).map((n) => n.toLowerCase()))];
const negated = (note: string, n: string) => new RegExp(`\\b(?:no|without|not|skip)\\s+(?:\\w+\\s+)?${n}`, "i").test(note);
const mentions = (note: string, n: string) => note.toLowerCase().includes(n) && !negated(note, n);
const holds = (dishes: string[], n: string) => dishes.some((x) => x.toLowerCase().includes(n) || sameDish(x, n));
/** A note about a dish on a meal without that dish: saved notes, and the message's meal lines (the notes in brackets). */
export function noteWithoutDish(db: Db, week: SlotDay[], message: string): string[] {
  const known = dishNames(db, week);
  const saved = week.filter((d) => d.date).flatMap((d) => [d.note, ...d.dishes.map((x) => x.note)].filter((n): n is string => !!n)
    .flatMap((note) => known.filter((n) => mentions(note, n) && !holds(names(d.dishes), n)).map((n) => `${keyOf(d)}: note "${note}" names ${n}`)));
  const said = message.split("\n").filter((l) => /^\s*(?:\w+day\s+)?(?:breakfast|lunch|dinner|[\w' ]+tiffin|[\w' ]+box)\b.*:/i.test(l) && l.includes("(")).flatMap((l) => {
    const notes = [...l.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]).join(" ");
    const dishes = l.replace(/\([^)]*\)/g, "").split(/[:,.]/).map((x) => x.trim()).filter(Boolean);
    return known.filter((n) => mentions(notes, n) && !holds(dishes, n)).map((n) => `line "${l.trim()}" notes ${n}`);
  });
  return [...saved, ...said];
}

export type Replay = Awaited<ReturnType<typeof runReplay>>;
/** What a home's checks need beyond the generic ones: the week planned, the changes each step asked (shown in its reply), a
 *  person's usual dish on meals set by hand, dishes at most `max` times a week per person, dishes at least `n` times in a span. */
export type HomeChecks = { span: { from: string; to: string }; asks?: Record<string, { date: string; slot: string; dish: string }[]>;
  ownDish?: { who: string; dish: RegExp }; atMost?: { dish: RegExp; max: number }[]; atLeast?: { dish: RegExp; n: number; from: string; to: string; why: string }[] };

/** The checks of a replayed home, each its own test so a failure reads plainly. */
export function registerChecks(it: (name: string, fn: () => Promise<void>) => void, expect: (v: unknown) => { toEqual: (x: unknown) => void },
  replay: () => Promise<Replay>, c: HomeChecks) {
  const at = (r: Replay, s: ReplayStep) => s.after.filter((d) => d.date && d.date >= c.span.from && d.date <= c.span.to);
  const edits = (r: Replay) => r.steps.filter((s) => s.named);
  it("the replay ran every step and used every logged read", async () => {
    const r = await replay();
    expect(r.errors).toEqual([]);
    expect(r.reads.map((_, i) => i).filter((i) => !r.f.used.has(i)).map((i) => `read ${i} unused: ${r.reads[i].lines.join(" / ").slice(0, 120)}`)).toEqual([]);
  });
  it("every step: the saved plan re-scores as the loop scored it, nothing below its bar unsaid, every change said", async () => {
    const r = await replay();
    expect(perStep(r.steps, (s) => s.problems)).toEqual([]);
  });
  it("no person has two plates at a meal (after every step)", async () => {
    const r = await replay();
    expect([...new Set(perStep(r.steps, (s) => doublePlates(r.k.kit.db, at(r, s))))]).toEqual([]);
  });
  it("no dish (by catalog id or its vegetable) at two home meals of a day the step changed", async () => {
    const r = await replay();
    expect(perStep(r.steps, (s) => repeatsOnChangedDays(r.k.kit.db, { ...s, after: at(r, s) }))).toEqual([]);
  });
  it("an edit changes nothing outside the meals it names", async () => {
    const r = await replay();
    expect(edits(r).flatMap((s) => outsideNamed(s).map((x) => `${s.name}: ${x}`))).toEqual([]);
  });
  it("an edit re-plans fewer than 10 meals", async () => {
    const r = await replay();
    expect(perStep(edits(r), (s) => bigReplan(s))).toEqual([]);
  });
  it("no meal loses its staple leaving only a dal", async () => {
    const r = await replay();
    expect(perStep(r.steps, staplesLost)).toEqual([]);
  });
  it("no edit reduces a meal to a single dish", async () => {
    const r = await replay();
    expect(perStep(edits(r), reducedToOne)).toEqual([]);
  });
  it("no visit or meal note says 3h or more of cooking for an everyday meal", async () => {
    const r = await replay();
    expect(perStep(r.steps, (s) => longCooking(s.message, at(r, s)))).toEqual([]);
  });
  it("no plate holds two rice dishes", async () => {
    const r = await replay();
    expect([...new Set(perStep(r.steps, (s) => twoRice(at(r, s))))]).toEqual([]);
  });
  it("a person's own dish is never also the family's dish at that meal", async () => {
    const r = await replay();
    expect([...new Set(perStep(r.steps, (s) => ownAlsoFamily(r.k.kit.db, at(r, s))))]).toEqual([]);
  });
  it("a note about a dish is only on a meal with that dish (saved notes and reply lines)", async () => {
    const r = await replay();
    expect([...new Set(perStep(r.steps, (s) => noteWithoutDish(r.k.kit.db, at(r, s), s.message)))]).toEqual([]);
  });
  it("every change asked is shown in the reply", async () => {
    const r = await replay();
    expect(perStep(r.steps, (s) => notShown(s.message, c.asks?.[s.name] ?? []))).toEqual([]);
  });
  it("a reply that applied the change never asks which day and meal", async () => {
    const r = await replay();
    expect(perStep(r.steps, askedWhenDone)).toEqual([]);
  });
  if (c.ownDish) it(`${c.ownDish.who}'s usual ${c.ownDish.dish.source} is on every meal the family set by hand`, async () => {
    const r = await replay();
    expect(perStep(edits(r), (s) => ownDishMissing(at(r, s), c.ownDish!.who, c.ownDish!.dish, s.named!))).toEqual([]);
  });
  for (const a of c.atMost ?? []) it(`${a.dish.source} at most ${a.max} times a week for one person`, async () => {
    const r = await replay();
    expect([...new Set(perStep(r.steps, (s) => tooOften(at(r, s), a.dish, a.max)))]).toEqual([]);
  });
  for (const a of c.atLeast ?? []) it(`${a.dish.source} at least ${a.n} times ${a.from}..${a.to} (${a.why})`, async () => {
    const r = await replay();
    const dates = [...new Set(mealsWith(at(r, r.steps.at(-1)!), a.dish, a.from, a.to).map((x) => x.split("|")[0]))];
    expect(dates.length >= a.n ? [] : [`only on ${dates.join(", ") || "no day"}`]).toEqual([]);
  });
}
