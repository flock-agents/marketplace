// The household model's one row (planner_household): load it, save it. Each part is JSON as the cycle gave it; code stores, never
// reads meaning out of it. A household with no row (a fresh install, or one from before 5.0) starts empty and redoes setup.
import type { NutritionAsk } from "./nutritionAsk";
import { asc, eq } from "drizzle-orm";
import { planner_household } from "../db/schema";
import type { Db, Emit } from "../family";
import { DEFAULT_BARS, DEFAULT_WEIGHTS, type Household, type TreeNode } from "./types";
import type { AddedDish, Portion } from "./nutrition";
import { dishKey } from "./shapes";
import type { PendingChoice, PendingRules } from "./keep";
import type { GroceryState } from "./grocery";
import { emptyOwed, type Owed } from "./owed";
import type { JoinerState } from "./joinerSetup";

/** The shape version of the stored document. A row of another version is not read (fresh start, docs/v5-core.md): 2 keeps
 *  the needs on the tree's nodes. */
export const MODEL_VERSION = 2;

/** A question the family was asked by the planner, open until a reply closes it. */
export type OpenQuestion = { text: string; at: string; closed?: string | null };
/** A chat line kept for the read's context. */
export type ChatLine = { id?: string; who: string; text: string; /** When the line was read (set as it is stored). */ at?: string;
  /** The speaker's relation to whoever set the planner up, as Flock knows it ("spouse", "husband"); none when not known. */
  relation?: string;
  /** The Butler's own note (tell's `from: "butler"`): read for context only, never anyone's words; stored as ASSISTANT. */
  note?: true };
/** How the Butler's own lines are named for the read: never the family's words. */
export const ASSISTANT = "Assistant";
/** Where the setup is: questions answered or skipped, open questions, chat ids read, the first plan, feedback, done. */
export type SetupState = {
  answered: string[];
  skipped: string[];
  questions: OpenQuestion[];
  read: string[];
  chat: ChatLine[];
  /** An open setup question answered in part, by its id: only the missing piece, worded by the read to recall what was said. */
  recall?: Record<string, string>;
  /** Questions handed out by the status ("anything special?"): a family reply that answers them closes them (cycle.ts closeHandedOut). */
  handedOut?: string[];
  /** When each handed-out question was handed out (ISO): a family line said before it (Flock's line ids start with their
   *  time) never closes it, so the reply that named the grocery apps never answers the connect offer made after it. */
  handedAt?: Record<string, string>;
  /** The ask handed out for a setup question before the first plan, as the focus worded it: it closes only once an assistant
   *  line carried it (cycle.ts closeHandedOut). */
  handedAsk?: Record<string, string>;
  /** How often each setup question was asked (setup.ts MAX_ASKS), by its id: `n` the family replies after it was put to them
   *  with no answer read for it (a failed read too), `since` when it was last put to them and not replied to yet (routes.ts
   *  statusNow sets it; cycle.ts countAsks counts a reply after it and clears it). */
  asks?: Record<string, { n: number; since?: string }>;
  /** The setup's first plan: its days, `sentAt`, when it went (ISO; cycle.ts markFirst), and `sent`, the household day it
   *  went (the 9 am grocery question goes on a later morning: setup.ts groceryMorningDue); `changed`, when a change they asked for was first applied to it (cycle.ts: the
   *  grocery question goes with that reply). */
  firstPlan?: { from: string; to: string; sent?: string; sentAt?: string; changed?: string } | null;
  /** When a plan asked for during the setup questions was sent with the offer to go on with them (SETUP_OFFER): the next family
   *  reply answers it, a yes going on with the questions and anything else pausing them. */
  offer?: string | null;
  /** The family said not now to going on with the questions: none is asked until they say go on, or the next plan they ask
   *  for offers them again. */
  paused?: boolean;
  /** When the family asked to do the setup again (read: setup_restart): until their next reply the status is a review of what is
   *  saved, asking what is wrong or missing. Closed by that reply (cycle.ts), never an answered question. */
  review?: string | null;
  feedbackAt?: string | null;
  /** When the family said the plan works as it is (the read's plan_ok): only then is the rest of the setup week planned. */
  settledAt?: string | null;
  /** When tracking was offered, once after the first plan's OK: never offered again, answered or not. */
  nutritionOffered?: string | null;
  /** The planner's own nutrition question (nutritionAsk.ts), open until the family's next reply, and every key it ever asked
   *  ("number:<need id>", "snack:<person id>"): each is asked once. */
  nutritionAsk?: NutritionAsk | null;
  nutritionAsked?: string[];
  /** The parts of it the family's last reply left unanswered, asked once more at that turn's answer (nutritionAsk.ts unanswered). */
  nutritionLeft?: Pick<NutritionAsk, "number" | "snack"> | null;
  /** Dishes found for a target the family's own could not meet, offered to add to their dishes (core/suggest.ts dishOffer): the
   *  family's next reply answers it (read: dishes_yes), a yes taking them up; any reply closes it. */
  dishOffer?: { dishes: string[]; at: string; line?: string } | null;
  /** A correction that fit several dishes, asked which (keep.ts whichDishLine): the question, the family's words and the dishes
   *  it fit. Shown to the next read as one of the planner's own open questions; the family's next reply closes it. */
  whichDish?: { ask: string; quote: string; dishes: string[]; at: string } | null;
  /** Every dish ever offered so (never offered twice). */
  dishesOffered?: string[];
  /** Each target said to be short ("<person id>|<nutrient>|<min>|<max>", cycle.ts shortKey): not said again on a request about
   *  someone else (owner, 19 Dec: "call it quits"). */
  shortSaid?: string[];
  /** When setup was first reported done (routes.ts statusNow): since owner 17/18 Dec, as soon as the first plan went. */
  doneAt?: string | null;
  /** When they were told how it goes from here (setup.ts HOW_IT_WORKS_NEXT, routes.ts statusNow), once. Null: setup is done
   *  and that is still to come (an answer to the plan, the grocery question or the connect offer). Missing while doneAt is
   *  set: a setup closed by an earlier build, which told them then or said nothing (setup.ts setupTold). */
  toldAt?: string | null;
  /** A request that did not say whether it holds this time only or every week (keep.ts): the question with its two options,
   *  and the standing need held back. The next family reply settles it: "Every …" saves the need, any other reply leaves the
   *  change as this time only. */
  choice?: PendingChoice | null;
  /** The saved rules and options last listed to the family, numbered (keep.ts savedRules): their next line may pick one to remove
   *  ("remove 2"), resolved in code; any other line clears it and is read as usual. */
  rules?: PendingRules | null;
  /** The grocery step (grocery.ts): the planner's own question and its one nudge, and each planning adult's offer to connect
   *  their own account and their answer. */
  grocery?: GroceryState;
  /** The re-plan owed for what tell saved (owed.ts). Owned by the store's owed()/setOwed(): save() keeps the row's own, so a
   *  household loaded before a message's model calls never undoes update_plan's clear, nor the other way round. */
  owed?: Owed;
  /** Each joiner's own setup (joinerSetup.ts), by Flock person id. Owned by the store's joiners()/setJoiner(): save() keeps the
   *  row's own, so a household save never drops or mixes a joiner's answers. */
  joiners?: Record<string, JoinerState>;
};

export type Stored = { household: Household; setup: SetupState };

export const emptyHousehold = (): Household => ({
  tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [] }],
  routine: { meals: [], where: [], cooks: [], words: [] },
  weights: { ...DEFAULT_WEIGHTS },
  bars: { ...DEFAULT_BARS },
});
export const emptySetup = (): SetupState => ({ answered: [], skipped: [], questions: [], read: [], chat: [] });

const parse = <T>(s: string, fallback: T): T => { try { return JSON.parse(s) as T; } catch { return fallback; } };

/** How a household was loaded, kept on the loaded household under a symbol (spreads keep it, JSON leaves it out): each person
 *  by id as canonical JSON, and when the row was last saved then. A save tells what its caller changed from what others saved
 *  since by it (review I3; re-review N1: by id, so a person a turn rebuilt through edits.ts node() still merges). */
const LOADED = Symbol("household as loaded");
type Loaded = { at: string; nodes: Map<string, string> };
/** JSON with every object's keys in order: the same value, the same text. */
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]])) : x));
/** A portion row's identity as nutrition.ts servingsOf reads it (re-review R1): the dish (and extra on it), the meal, the date and
 *  who stated it. Two rows of one key are one amount said twice; rows of other keys never conflict, so a family row is never
 *  dropped for a model row (a dated revise row, a stage-sized one) of the same dish. */
const rowKey = (r: Portion): string =>
  [dishKey(r.dish ?? r.kind ?? ""), r.extra ? dishKey(r.extra) : "", (r.meal ?? "").trim().toLowerCase(), r.date ?? "", r.by].join("|");
/** A person's portions merged: the rows saved now, less the ones the caller took off since its load, with the ones it added. A
 *  row identity (rowKey) both changed keeps one side's rows, the most recent change's (re-review N2): the row's when it was
 *  saved since the caller's load (a Week-page step made while a chat turn waited for the model), else the caller's. */
function mergeRows(base: readonly Portion[], ours: readonly Portion[], now: readonly Portion[], rowNewer: boolean): Portion[] {
  const b = new Set(base.map(canon)), o = new Set(ours.map(canon)), n = new Set(now.map(canon));
  const theirs = new Set([...base.filter((r) => !n.has(canon(r))), ...now.filter((r) => !b.has(canon(r)))].map(rowKey));
  const mine = new Set([...base.filter((r) => !o.has(canon(r))), ...ours.filter((r) => !b.has(canon(r)))].map(rowKey));
  const both = new Set([...mine].filter((k) => theirs.has(k)));
  const keep = (r: Portion, side: "now" | "ours") => !both.has(rowKey(r)) || (side === "now") === rowNewer;
  return [...now.filter((r) => keep(r, "now") && (both.has(rowKey(r)) || !(b.has(canon(r)) && !o.has(canon(r))))),
    ...ours.filter((r) => keep(r, "ours") && (both.has(rowKey(r)) ? !rowNewer : !b.has(canon(r)) && !n.has(canon(r))))];
}
/** The caller's tree over the row's (save): see HouseholdStore.save. */
function treeToSave(ours: readonly TreeNode[], row: readonly TreeNode[], loaded: Loaded | undefined, rowAt: string): TreeNode[] {
  const now = new Map(row.map((n) => [n.id, n]));
  // The row saved at or after the caller's load: its changes are the newer.
  const rowNewer = !!loaded && rowAt >= loaded.at;
  const out = ours.map((n) => {
    const r = now.get(n.id);
    if (!r) return n;
    const was = loaded?.nodes.get(n.id);
    const { added: _given, ...mine } = n;
    const added = r.added ? { added: r.added } : {};
    // Not changed by the caller: as saved now.
    if (was !== undefined && canon(n) === was) return r;
    // Nothing saved since the caller's load, or a person the caller did not load: the caller's, with the row's added dishes.
    if (was === undefined || canon(r) === was) return { ...mine, ...added };
    const portions = mergeRows((JSON.parse(was) as TreeNode).portions ?? [], n.portions ?? [], r.portions ?? [], rowNewer);
    return { ...mine, ...(portions.length || n.portions ? { portions } : {}), ...added };
  });
  // A person saved since the caller's load (a joiner added while a turn ran) stays (re-review N3); one the caller loaded and
  // took off stays off.
  const mineIds = new Set(ours.map((n) => n.id));
  return loaded ? [...out, ...row.filter((r) => !mineIds.has(r.id) && !loaded.nodes.has(r.id))] : out;
}

export type HouseholdStore = { load(): Stored;
  /** Save the household. What was saved after `s` was loaded is kept only for a person's portions and added dishes, and for
   *  whole people (review I3: a chat turn waits seconds for the model between its load and its save, while the Week page steps
   *  portions and adds dishes). A person's added dishes are the row's own (setAdded writes them). A person the caller did not
   *  change is kept as saved now. A person it changed is saved as the caller has them, but for the portions: those changed
   *  since are kept with the caller's own, and a row identity (dish, extra, meal, date, who said it) both changed keeps the
   *  most recent change's rows (the one saved since the load). Every other field of a person both changed (notes, needs, time
   *  away, targets, age...) is the caller's: a later save of those is undone, as before. A person added since the load is kept;
   *  one removed since is written back if the caller has them. A household not from load() (no record of its load) is saved as
   *  given, but for the added dishes. */
  save(s: Stored, by: string): void;
  /** Change one person's added dishes (core/added.ts), the rest of the row as it is now; every person's added dishes dated before
   *  `since` go (review M5: none is kept past the plan's history). Returns the person's list after, null when no such person. */
  setAdded(who: string, f: (list: AddedDish[]) => AddedDish[], by: string, since?: string): AddedDish[] | null;
  /** Every person's added dishes dated before `since` go. */
  pruneAdded(since: string, by: string): void;
  /** The re-plan owed (owed.ts), empty when none. */ owed(): Owed;
  /** Keep the re-plan owed; the rest of the row stays as it is. */ setOwed(o: Owed, by: string): void;
  /** Every joiner's own setup, by person id. */ joiners(): Record<string, JoinerState>;
  /** Keep one joiner's own setup; the rest of the row (and every other joiner) stays as it is. */ setJoiner(personId: string, s: JoinerState, by: string): void };

export function householdStore(db: Db, emit: Emit): HouseholdStore {
  const row = () => db.select().from(planner_household).where(eq(planner_household.version, MODEL_VERSION)).orderBy(asc(planner_household.created_at)).limit(1).get();
  const store: HouseholdStore = {
    load() {
      const r = row();
      if (!r) return { household: emptyHousehold(), setup: emptySetup() };
      const empty = emptyHousehold();
      const tree = parse(r.tree, empty.tree).map((n) => ({ ...n, about: n.about ?? [], needs: n.needs ?? [] }));
      return {
        household: { tree, routine: parse(r.routine, empty.routine), weights: { ...empty.weights, ...parse(r.weights, empty.weights) },
          bars: { ...empty.bars, ...parse(r.bars, empty.bars) }, [LOADED]: { at: r.updated_at ?? r.created_at ?? "", nodes: new Map(tree.map((n) => [n.id, canon(n)])) } as Loaded },
        setup: { ...emptySetup(), ...parse(r.setup, {}) },
      };
    },
    save(s, by) {
      const had = row();
      // The re-plan owed is the row's own (setOwed's), whatever the caller loaded.
      const kept = had ? parse<{ owed?: Owed; joiners?: Record<string, JoinerState> }>(had.setup, {}) : {};
      const owed = kept.owed, joiners = kept.joiners;
      const { owed: _given, joiners: _joiners, ...setup } = s.setup;
      const tree = had ? treeToSave(s.household.tree, parse<TreeNode[]>(had.tree, []), (s.household as { [LOADED]?: Loaded })[LOADED], had.updated_at ?? had.created_at ?? "") : s.household.tree;
      const values = { version: MODEL_VERSION, tree: JSON.stringify(tree), routine: JSON.stringify(s.household.routine),
        weights: JSON.stringify(s.household.weights), bars: JSON.stringify(s.household.bars ?? DEFAULT_BARS), setup: JSON.stringify({ ...setup, ...(owed ? { owed } : {}), ...(joiners ? { joiners } : {}) }) };
      const out = had
        ? db.update(planner_household).set({ ...values, updated_at: new Date().toISOString(), updated_by: by }).where(eq(planner_household.id, had.id)).returning().get()
        : db.insert(planner_household).values({ ...values, updated_by: by }).returning().get();
      emit("planner_household", out.id, had ? "update" : "insert", by);
    },
    setAdded(who, f, by, since) {
      const had = row();
      if (!had) return null;
      const tree = parse<TreeNode[]>(had.tree, []);
      if (!tree.some((n) => n?.id === who)) return null;
      // Dated before `since`, or not an added dish at all: gone.
      const keep = (list: AddedDish[]) => (since ? list.filter((a) => !!a && typeof a === "object" && typeof a.date === "string" && a.date >= since) : list);
      const out = tree.map((n) => (n?.id === who ? { ...n, added: keep(f(keep(Array.isArray(n.added) ? n.added : []))) }
        : Array.isArray(n?.added) && keep(n.added).length !== n.added.length ? { ...n, added: keep(n.added) } : n));
      const saved = db.update(planner_household).set({ tree: JSON.stringify(out), updated_at: new Date().toISOString(), updated_by: by }).where(eq(planner_household.id, had.id)).returning().get();
      emit("planner_household", saved.id, "update", by);
      return out.find((n) => n.id === who)!.added ?? [];
    },
    pruneAdded(since, by) {
      const had = row();
      if (!had) return;
      const tree = parse<TreeNode[]>(had.tree, []);
      let gone = 0;
      const out = tree.map((n) => {
        if (!Array.isArray(n?.added)) return n;
        const kept = n.added.filter((a) => !!a && typeof a === "object" && typeof a.date === "string" && a.date >= since);
        gone += n.added.length - kept.length;
        return kept.length === n.added.length ? n : { ...n, added: kept };
      });
      if (!gone) return;
      const saved = db.update(planner_household).set({ tree: JSON.stringify(out), updated_at: new Date().toISOString(), updated_by: by }).where(eq(planner_household.id, had.id)).returning().get();
      emit("planner_household", saved.id, "update", by);
    },
    owed() {
      const r = row();
      return { ...emptyOwed(), ...(r ? parse<{ owed?: Owed }>(r.setup, {}).owed : undefined) };
    },
    setOwed(owed, by) {
      if (!row()) store.save({ household: emptyHousehold(), setup: emptySetup() }, by);
      const had = row()!;
      const setup = { ...parse<Record<string, unknown>>(had.setup, {}), owed };
      const out = db.update(planner_household).set({ setup: JSON.stringify(setup), updated_at: new Date().toISOString(), updated_by: by }).where(eq(planner_household.id, had.id)).returning().get();
      emit("planner_household", out.id, "update", by);
    },
    joiners() {
      const r = row();
      return { ...(r ? parse<{ joiners?: Record<string, JoinerState> }>(r.setup, {}).joiners : undefined) };
    },
    setJoiner(personId, state, by) {
      if (!row()) store.save({ household: emptyHousehold(), setup: emptySetup() }, by);
      const had = row()!;
      const cur = parse<Record<string, unknown>>(had.setup, {});
      const joiners = { ...(cur.joiners as Record<string, JoinerState> | undefined), [personId]: state };
      const out = db.update(planner_household).set({ setup: JSON.stringify({ ...cur, joiners }), updated_at: new Date().toISOString(), updated_by: by }).where(eq(planner_household.id, had.id)).returning().get();
      emit("planner_household", out.id, "update", by);
    },
  };
  return store;
}