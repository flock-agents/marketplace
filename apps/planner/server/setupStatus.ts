// The setup's checklist for the Butler (agentInterface.setup, the `status` operation; spec 2026-11-27 "Contract"). Built from
// the planner's own setup questions (flock.app.json setup[]): their ids, their wording and their recall form. Deterministic
// and fast: rows read, no model.
//
//   A question is answered once the setup chat apply_setup read has it asked (its wording, or its topic words, in a Butler
//   line) with a reply after it (setup_state.asked). Facts already saved for it (said in passing) are `heard`, and it is asked
//   in its recall form ("You mentioned idli and poha for breakfast. Anything else?").
//   Blocking: the questions without a default, asked before the first plan; at most NOW_MAX of them are "now"
//   (blocks_first_task), the rest come after (later). Questions with a default never block (improves, with the default).
//   The grocery questions come after the first plan (improves), one app at a time with the person's yes.
//   Stage: asking until every blocking question is answered; first_task until today is planned; feedback until the
//   SETUP_PLAN_DAYS from the first plan's start are planned, a round of feedback was saved and the grocery apps were asked;
//   then done.
import type { Hono } from "hono";
import { _settings } from "@flock/app-kit";
import { and, eq, gt, isNotNull, ne } from "drizzle-orm";
import { items as items_t, library as library_t, people as people_t, plan_feedback, rules as rules_t, slot_days } from "./db/schema";
import { APP_NAMES, type GroceryApp } from "./db/constants";
import { addDays, todayStr } from "./dates";
import { cookVisits, daysSaid, getHouse, houseView, isObject, refuse, writeRoutes, type Db, type Emit } from "./family";
import { cookLine, daysOf, ruleSaid, type SetupState } from "./setup";
import { AFTER_PLAN, QUESTIONS, type Question } from "./setupQuestions";
import { listRules, listSlots } from "./slotStore";

// ── The answer ──

export type Critical = "blocks_first_task" | "improves" | "later";
export type Missing = { id: string; what: string; critical: Critical; ask?: string; default?: string; heard?: string };
export type Stage = "asking" | "first_task" | "feedback" | "done";
export type SetupStatus = { ready: boolean; stage: Stage; known: string[]; missing: Missing[]; first_task: string; next?: string };

/** The first plan of the setup: this many days from today; then the rest of the first week. */
export const FIRST_PLAN_DAYS = 3;
export const SETUP_PLAN_DAYS = 7;
/** A setup whose first plan is this old is done, whatever is left. */
export const SETUP_SETTLED_DAYS = 14;
/** The blocking questions given as "now" at a time. */
export const NOW_MAX = 3;
const HEARD_MAX = 160;
/** Whole days from `a` to `b` (YYYY-MM-DD). */
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T12:00:00`) - Date.parse(`${a}T12:00:00`)) / 86_400_000);

export const FIRST_TASK = `Make a ${FIRST_PLAN_DAYS}-day meal plan from today`;
export const HOW_IT_WORKS_NEXT = "Setup is done: tell them once, in one short message, how it goes from here: a plan for the week every Sunday, a check at 3 pm and 7 pm with the cart, nothing ordered without their yes, and a reel they send can be saved as a recipe";

// ── What it is read from ──

export type StatusHousehold = { people: { name: string; group: string; self: boolean }[]; cookName: string | null; hasCook: boolean; groceriesBy: boolean;
  weekly: { person: string; where: string; weekdays: string[] }[] };
export type Snapshot = {
  household: StatusHousehold;
  /** The question ids answered in the setup chat (setup_state.asked). */ asked: string[];
  /** What was heard for each question, in the family's words (empty: nothing). */ heard: Record<string, string>;
  /** Lines of what is saved, for `known`. */ saved: string[];
  apps: { named: string[]; connected: string[]; historyRead: boolean };
  /** Boxes and own meals of children (childDiffers). */ childOwn: string[];
  planned: string[]; feedback: boolean; asks: string[];
};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, "")}...`);

/** A `when` of the manifest, on the snapshot: terms joined by "and", each optionally "!", "household.<fact>" or "<fact> has <x>". */
export function holds(when: string | undefined, s: Snapshot): boolean {
  if (!when) return true;
  const h = s.household;
  const fact = (t: string): boolean => {
    const has = /^household\.help has cook$/.exec(t);
    if (has) return h.hasCook;
    switch (t) {
      case "household.people": return h.people.length > 0;
      case "household.children": return h.people.some((p) => p.group === "child");
      case "household.groceriesBy": return h.groceriesBy;
      case "groceryApps": return s.apps.named.length > 0 || s.apps.connected.length > 0;
      case "childDiffers": return s.childOwn.length > 0;
      default: return false;
    }
  };
  return when.split(/\s+and\s+/).every((t) => (t.trim().startsWith("!") ? !fact(t.trim().slice(1).trim()) : fact(t.trim())));
}

/** The weekday lunch line from the household's weekly patterns, the speaker as "you" (contract §10 {{lunchKnown}}); null: none. */
export function lunchKnown(h: StatusHousehold): string | null {
  const away = new Map<string, string[]>();
  for (const w of h.weekly) {
    if (w.where === "home" || !w.weekdays.some((d) => ["Mon", "Tue", "Wed", "Thu", "Fri"].includes(d))) continue;
    const who = h.people.find((p) => same(p.name, w.person));
    (away.get(w.where) ?? away.set(w.where, []).get(w.where)!).push(who?.self ? "you" : w.person);
  }
  if (!away.size) return null;
  const parts = [...away.entries()].map(([where, ps]) => {
    const who = ps.includes("you") ? ["you", ...ps.filter((p) => p !== "you")] : ps;
    return `${andList(who)} ${who.length > 1 || who[0] === "you" ? "are" : "is"} at ${where === "office" || where === "work" ? "the office" : where}`;
  });
  const home = h.people.filter((p) => !h.weekly.some((w) => same(w.person, p.name) && w.where !== "home")).map((p) => (p.self ? "you" : p.name));
  return `On weekdays ${parts.join(" and ")}${home.length ? `; ${andList(home)} ${home.length > 1 || home[0] === "you" ? "have" : "has"} lunch at home` : ""}.`;
}

/** A wording with its placeholders filled; null when one cannot be (the question's fallback is asked then). */
function fill(text: string, s: Snapshot, heard?: string): string | null {
  const kids = s.household.people.filter((p) => p.group === "child").map((p) => p.name);
  const values: Record<string, string | null> = {
    you: "you", heard: heard ?? null, cookName: s.household.cookName ?? "your cook", children: kids.length ? andList(kids) : null,
    lunchKnown: lunchKnown(s.household), boughtSaid: null,
  };
  let ok = true;
  const out = text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => { const v = values[k]; if (!v) ok = false; return v ?? ""; });
  return ok ? out.replace(/\s+/g, " ").trim() : null;
}

function askOf(q: Question, s: Snapshot, heard?: string): string {
  if (heard && q.recall) { const r = fill(q.recall, s, cut(heard, HEARD_MAX)); if (r) return r; }
  return fill(q.ask, s) ?? (q.fallback ? fill(q.fallback, s) : null) ?? fill(q.reask ?? "", s) ?? q.ask.replace(/\{\{\w+\}\}/g, "").trim();
}

/** What a question is about, for the checklist: its fills in plain words. */
const WHAT: Record<string, string> = {
  pain: "The hardest part of meals", apps: "The grocery apps", mainApp: "The main grocery app", lunchWhere: "Weekday lunch: who has it at home, who carries it",
  cook: "The cook's meals and times", cookTime: "The cook's time", otherDays: "Who cooks on other days, and meals eaten out or ordered in",
  childSame: "Whether the children eat the family's food", familyBreakfast: "The family's breakfasts", familyLunch: "The family's lunches",
  familyDinner: "The family's dinners", childMeals: "The children's own meals and boxes", differently: "Anyone who eats differently",
  subscriptions: "Anything on a subscription", connectLater: "Signing in to a grocery app", orderFindings: "What their orders say they buy",
};

// ── The status ──

/** Were the grocery apps asked about: one connected or named, or the question answered. */
const groceryAsked = (s: Snapshot): boolean => s.apps.connected.length > 0 || s.apps.named.length > 0 || s.asked.includes("apps") || s.asked.includes("connectLater");
const unplanned = (s: Snapshot, start: string, n: number): string[] => Array.from({ length: n }, (_, i) => addDays(start, i)).filter((d) => !s.planned.includes(d));

/** The status from a snapshot: pure, for tests. */
export function setupStatus(s: Snapshot, today: string, questions: Question[] = QUESTIONS): SetupStatus {
  const known = [...s.saved];
  const planned = s.planned.length > 0;
  const seen = new Set<string>();
  const blocking: Missing[] = [], other: Missing[] = [];
  for (const q of questions) {
    if (seen.has(q.id) || !holds(q.when, s)) continue;
    seen.add(q.id);
    const after = AFTER_PLAN.has(q.id);
    if (after && !planned) continue;
    if (q.id === "orderFindings" && !s.apps.historyRead) continue;
    if (s.asked.includes(q.id)) continue;
    const heard = s.heard[q.id] || undefined;
    const item: Missing = { id: q.id, what: WHAT[q.id] ?? q.id, critical: "blocks_first_task", ask: askOf(q, s, heard), ...(heard ? { heard: cut(heard, HEARD_MAX) } : {}) };
    if (after || q.default !== undefined) other.push({ ...item, critical: "improves", ...(q.assume ? { default: q.assume } : {}) });
    else blocking.push(item);
  }
  if (planned && !groceryAsked(s)) other.sort((a, b) => Number(AFTER_PLAN.has(b.id)) - Number(AFTER_PLAN.has(a.id)));
  const missing = [...blocking.map((m, i) => (i < NOW_MAX ? m : { ...m, critical: "later" as const })), ...other];
  const ready = blocking.length === 0;
  const stage = stageOf(s, ready, today);
  const next = nextOf(s, stage, blocking, today);
  return { ready, stage, known, missing, first_task: FIRST_TASK, ...(next ? { next } : {}) };
}

function stageOf(s: Snapshot, ready: boolean, today: string): Stage {
  const start = s.planned[0];
  if (start && daysBetween(start, today) >= SETUP_SETTLED_DAYS) return "done";
  if (!ready) return "asking";
  if (start && s.feedback && !unplanned(s, start, SETUP_PLAN_DAYS).length && groceryAsked(s)) return "done";
  if (!s.planned.includes(today)) return "first_task";
  return "feedback";
}

function nextOf(s: Snapshot, stage: Stage, blocking: Missing[], today: string): string | undefined {
  if (stage === "asking") {
    const now = blocking.slice(0, NOW_MAX).map((m) => m.id);
    return `Ask ${now.length > 1 ? "these" : "this"} now, in the app's words (recall form where something was heard): ${now.join(", ")}. After each reply, call apply_setup with the setup chat so far`;
  }
  if (stage === "first_task") return `Do the first task now, in this turn: make_plan { from: "${today}", days: ${FIRST_PLAN_DAYS} }; send its message as it is`;
  if (stage === "feedback") {
    if (!s.feedback) return "Ask one question about the plan; save what they say, and plan again the days it changes";
    const gap = unplanned(s, s.planned[0], SETUP_PLAN_DAYS);
    if (gap.length) return `Plan the rest of the week: make_plan { from: "${gap[0]}", days: ${daysBetween(gap[0], addDays(s.planned[0], SETUP_PLAN_DAYS - 1)) + 1} }`;
    if (!groceryAsked(s)) return "Ask which grocery apps they use; connect them one at a time with their yes, then read their past orders (import_order_history)";
  }
  if (stage === "done") return HOW_IT_WORKS_NEXT;
  return undefined;
}

// ── Reading the household ──

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const fact = (h: unknown, key: string): unknown => (isObject(h) ? h[`household.${key}`] ?? h[key] : undefined);

/** The household facts Flock holds, as the status reads them. */
export function statusHousehold(h: unknown): StatusHousehold {
  const people = arr(fact(h, "people")).filter(isObject).filter((p) => str(p.name)).map((p) => {
    const age = typeof p.age === "number" ? p.age : null;
    const group = str(p.group).toLowerCase() || (age !== null && age < 18 ? "child" : "adult");
    return { name: str(p.name), group, self: same(str(p.relation ?? p.relationship), "self") };
  });
  const cooks = arr(fact(h, "help")).filter(isObject).filter((x) => same(str(x.role), "cook"));
  const gb = fact(h, "groceriesBy");
  const weekly = arr(fact(h, "weekly")).filter(isObject).filter((w) => str(w.person))
    .map((w) => ({ person: str(w.person), where: str(w.where) || "home", weekdays: daysOf(w.weekdays) as string[] }));
  return { people, hasCook: cooks.length > 0, cookName: cooks.map((c) => str(c.name)).find(Boolean) ?? null,
    groceriesBy: Array.isArray(gb) ? gb.length > 0 : !!str(gb), weekly };
}

function savedSetting(db: Db, key: string): string | null {
  try { const v = db.select({ value: _settings.value }).from(_settings).where(eq(_settings.key, key)).get()?.value; return v ? String(JSON.parse(v)) : null; }
  catch { return null; }
}

const stateOf = (db: Db): (Partial<SetupState> & { asked?: string[] }) => {
  try { const v = JSON.parse(getHouse(db).setup_state ?? "null"); return isObject(v) ? v : {}; } catch { return {}; }
};

/** Was something said about the plan since the first one was made: feedback kept (plan_feedback), a rule, a person, a dish or
 *  a meal changed by the family or their agent (never the app's own re-plan). */
function feedbackSince(db: Db, firstAt: string | null): boolean {
  if (!firstAt) return false;
  const byFamily = (t: typeof rules_t | typeof people_t | typeof library_t | typeof slot_days) => and(gt(t.updated_at, firstAt), ne(t.updated_by, "app"));
  return !!(db.select({ id: plan_feedback.id }).from(plan_feedback).limit(1).get()
    || db.select({ id: rules_t.id }).from(rules_t).where(byFamily(rules_t)).limit(1).get()
    || db.select({ id: people_t.id }).from(people_t).where(byFamily(people_t)).limit(1).get()
    || db.select({ id: library_t.id }).from(library_t).where(byFamily(library_t)).limit(1).get()
    || db.select({ id: slot_days.id }).from(slot_days).where(and(byFamily(slot_days), eq(slot_days.edited, 1))).limit(1).get());
}

const appName = (id: string): string => APP_NAMES[id as GroceryApp] ?? id;

export function readSnapshot(db: Db, household: unknown): Snapshot {
  const h = getHouse(db), view = houseView(h), state = stateOf(db);
  const hh = statusHousehold(household);
  if (!hh.hasCook && h.cook_name) hh.cookName = h.cook_name;
  const slots = listSlots(db), rules = listRules(db);
  const meals = state.meals ?? {};
  const mealOf = (name: string) => Object.entries(meals).find(([k]) => same(k, name))?.[1] ?? "";
  const kids = hh.people.filter((p) => p.group === "child").map((p) => p.name);
  const childOwn = slots.filter((s) => s.kind !== "main" && s.usual_people.length && s.usual_people.every((p) => kids.some((k) => same(k, p)))).map((s) => s.name);
  const cook = h.cook_name || h.cook_days ? cookLine({ name: h.cook_name, days: view.cook_days, visits: cookVisits(h.cook_arrival), limits_words: null }) : "";
  const skips = slots.flatMap((s) => s.skip_days.map((d) => `${s.name} ${d.skip === "eaten_out" ? "eaten out" : "ordered in"} ${daysSaid([d.day])}`));
  const subs = db.select({ name: items_t.name, by: items_t.subscription }).from(items_t).where(isNotNull(items_t.subscription)).all();
  const named = [savedSetting(db, "grocery_app"), savedSetting(db, "fallback_app")].filter((x): x is string => !!x && x !== "none");
  const heard: Record<string, string> = {
    lunchWhere: [...new Set((state.weekday_lunch ?? []).map((w) => w.quote).filter(Boolean))].join("; "),
    cook, cookTime: h.cook_time_limit ?? "",
    otherDays: [...(state.family_cooks ?? []).map((f) => f.quote), ...skips].filter(Boolean).join("; "),
    childSame: childOwn.join(", "),
    familyBreakfast: mealOf("Breakfast"), familyLunch: mealOf("Lunch"), familyDinner: mealOf("Dinner"),
    childMeals: childOwn.map((n) => (mealOf(n) ? `${n}: ${mealOf(n)}` : "")).filter(Boolean).join("; "),
    differently: rules.map((r) => `${r.who ?? "Everyone"}: ${ruleSaid(r)}`).join("; "),
    subscriptions: subs.map((x) => `${x.name} (${x.by})`).join(", "),
    apps: [...new Set([...named, ...view.connected_apps])].map(appName).join(", "),
  };
  const saved = [
    ...Object.entries(meals).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`),
    ...(cook ? [cook] : []),
    ...rules.map((r) => `${r.who ?? "Everyone"}: ${ruleSaid(r)}`),
    ...(view.connected_apps.length ? [`Grocery apps connected: ${andList(view.connected_apps.map(appName))}`] : named.length ? [`Grocery app: ${appName(named[0])} (not connected yet)`] : []),
  ].map((l) => cut(l, 200));
  const dated = db.select({ date: slot_days.date, created_at: slot_days.created_at }).from(slot_days).where(isNotNull(slot_days.date)).all();
  const planned = [...new Set(dated.map((r) => r.date!))].sort();
  const firstAt = dated.map((r) => r.created_at).filter((x): x is string => !!x).sort()[0] ?? null;
  return { household: hh, asked: state.asked ?? [], heard, saved, apps: { named, connected: view.connected_apps, historyRead: Object.keys(view.history_synced).length > 0 },
    childOwn, planned, feedback: feedbackSince(db, firstAt), asks: state.asks ?? [] };
}

// ── The route ──

export function mountSetupStatusRoute(hono: Hono<any>, db: Db, _emit: Emit, opts: { household?: () => Promise<unknown>; now?: () => Date } = {}) {
  const write = writeRoutes(hono);
  // status { person? }: the setup's checklist (the Butler's setup reads it every turn). The household's status is the same for
  // everyone in it.
  write("/api/setup/status", async (b) => {
    if (b.person !== undefined && b.person !== null && typeof b.person !== "string") refuse("person must be a name");
    const household = opts.household ? await opts.household().catch(() => null) : null;
    return { body: setupStatus(readSnapshot(db, household), todayStr((opts.now ?? (() => new Date()))())) };
  });
}
