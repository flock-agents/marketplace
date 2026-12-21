// The household model's one row (planner_household): load it, save it. Each part is JSON as the cycle gave it; code stores, never
// reads meaning out of it. A household with no row (a fresh install, or one from before 5.0) starts empty and redoes setup.
import { asc, eq } from "drizzle-orm";
import { planner_household } from "../db/schema";
import type { Db, Emit } from "../family";
import { DEFAULT_BARS, DEFAULT_WEIGHTS, type Household } from "./types";
import type { PendingChoice, PendingRules } from "./keep";
import type { GroceryState } from "./grocery";
import { emptyOwed, type Owed } from "./owed";
import type { JoinerState } from "./joinerSetup";

/** The shape version of the stored document. A row of another version is not read (fresh start, docs/v5-core.md): 2 keeps
 *  the needs on the tree's nodes. */
export const MODEL_VERSION = 2;

/** How often each setup question was asked, by its id (SetupState.asks). */
export type Asks = Record<string, { n: number; since?: string; late?: number }>;
/** A question the family was asked by the planner, open until a reply closes it. */
export type OpenQuestion = { text: string; at: string; closed?: string | null };
/** A chat line kept for the read's context. */
export type ChatLine = { id?: string; who: string; text: string; /** When the line was read (set as it is stored). */ at?: string;
  /** The speaker's relation to whoever set the planner up, as Flock knows it ("spouse", "husband"); none when not known. */
  relation?: string };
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
   *  with no answer read for it (never a failed read), `since` when it was last put to them and not replied to yet (routes.ts
   *  statusNow sets it; cycle.ts countAsks counts a reply after it and clears it), `late` how often it was handed to the agent after a
   *  plan was made ("anything special?" only: setup.ts lateSpecial). */
  asks?: Asks;
  /** The planner's own questions given with a morning message (questions.ts), by id: the mornings each was given (setup.ts MAX_ASKS
   *  at most). Given is not asked. */
  given?: Record<string, { days: string[] }>;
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

export type HouseholdStore = { load(): Stored; save(s: Stored, by: string): void;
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
      return {
        household: { tree: parse(r.tree, empty.tree).map((n) => ({ ...n, about: n.about ?? [], needs: n.needs ?? [] })), routine: parse(r.routine, empty.routine), weights: { ...empty.weights, ...parse(r.weights, empty.weights) },
          bars: { ...empty.bars, ...parse(r.bars, empty.bars) } },
        setup: { ...emptySetup(), ...parse(r.setup, {}) },
      };
    },
    save(s, by) {
      const had = row();
      // The re-plan owed is the row's own (setOwed's), whatever the caller loaded.
      const kept = had ? parse<{ owed?: Owed; joiners?: Record<string, JoinerState> }>(had.setup, {}) : {};
      const owed = kept.owed, joiners = kept.joiners;
      const { owed: _given, joiners: _joiners, ...setup } = s.setup;
      const values = { version: MODEL_VERSION, tree: JSON.stringify(s.household.tree), routine: JSON.stringify(s.household.routine),
        weights: JSON.stringify(s.household.weights), bars: JSON.stringify(s.household.bars ?? DEFAULT_BARS), setup: JSON.stringify({ ...setup, ...(owed ? { owed } : {}), ...(joiners ? { joiners } : {}) }) };
      const out = had
        ? db.update(planner_household).set({ ...values, updated_at: new Date().toISOString(), updated_by: by }).where(eq(planner_household.id, had.id)).returning().get()
        : db.insert(planner_household).values({ ...values, updated_by: by }).returning().get();
      emit("planner_household", out.id, had ? "update" : "insert", by);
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