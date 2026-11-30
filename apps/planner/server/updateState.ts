// What the update operation keeps between calls (house.update_state), read by the status too: the chat ids already read, the
// chat lines kept for the setup reader, updates held for a question (a must, or temporary or for good), the last good gaps
// (asked from when a read fails), musts said only in words, and the plan feedback rounds.
import { eq } from "drizzle-orm";
import { house } from "./db/schema";
import type { Db } from "./family";
import type { SaidSource } from "./db/constants";

export type ChatLine = { id: string; who: string; text: string };
export type Held = { id: string; lines: string[]; ask: string; why: "must" | "unclear"; by?: string | null; source?: string };
export type Gap = { id: string; ask: string; why: string; topic?: "people" | "meals" | "cooking" | "other" };
/** A line from a read that failed, kept to be read first next time. */
export type UnreadLine = { key: string; q: boolean; who: string | null; text: string; source: SaidSource; confirmed: boolean };
/** A line read, by its key, and when (an old state's bare keys are read as now). */
export type ReadMark = string | { k: string; at: string };
export type UpdateState = { read?: ReadMark[]; chat?: ChatLine[]; held?: Held[]; gaps?: Gap[]; musts_open?: string[]; feedback_rounds?: number; unread?: UnreadLine[];
  /** A setup question answered with nothing to save, by id: the family's words for it ("the cook handles everything"). */ answered_words?: Record<string, string>;
  /** The planned days an invariant re-planned once (date|slot): never re-planned for it again (round 15: no loop). */ settled?: string[] };

/** The chat lines kept for the reader's "recent" (references: "he", "that one", "yes"): the newest this many. */
export const CHAT_KEPT = 20;
/** The lines read kept by key, so one is never read twice: the newest this many, none older than READ_DAYS. */
export const READ_KEPT = 1000;
export const READ_DAYS = 14;
const keyOf = (m: ReadMark) => (typeof m === "string" ? m : m.k);
/** The keys of the lines read. */
export const readKeys = (s: UpdateState): Set<string> => new Set((s.read ?? []).map(keyOf));
/** Lines read now, beside those read before (each key once, with its newest time). */
export function markRead(s: UpdateState, keys: string[], at: string = new Date().toISOString()): ReadMark[] {
  const fresh = new Set(keys);
  return [...(s.read ?? []).filter((m) => !fresh.has(keyOf(m))), ...keys.map((k) => ({ k, at }))];
}
/** What is kept of the read keys: within READ_DAYS and the newest READ_KEPT (round 12: the state grew with every line). */
export function keptReads(read: ReadMark[], now: Date = new Date()): ReadMark[] {
  const since = new Date(now.getTime() - READ_DAYS * 86_400_000).toISOString();
  return read.map((m) => (typeof m === "string" ? { k: m, at: now.toISOString() } : m)).filter((m) => m.at >= since).slice(-READ_KEPT);
}

export function updateState(h: { update_state: string | null }): UpdateState {
  try { const v = JSON.parse(h.update_state ?? "null"); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; }
}
export function saveUpdateState(db: Db, id: string, s: UpdateState, by: string): void {
  const kept: UpdateState = { ...s, chat: (s.chat ?? []).slice(-CHAT_KEPT), read: keptReads(s.read ?? []) };
  db.update(house).set({ update_state: JSON.stringify(kept), updated_at: new Date().toISOString(), updated_by: by }).where(eq(house.id, id)).run();
}
/** The state changed as it is now, read and written in one step: a pass that ran beside another (a feedback and an update
 *  sent at once) changes only what it read, never undoing the other's (live run 27 Nov: a visit held for its question was
 *  lost that way). */
export function patchUpdateState(db: Db, id: string, patch: (now: UpdateState) => UpdateState, by: string): void {
  const row = db.select({ update_state: house.update_state }).from(house).where(eq(house.id, id)).get();
  saveUpdateState(db, id, patch(updateState(row ?? { update_state: null })), by);
}

// ── The questions for the family (spec 2026-11-29 "Confirms"): each kept once, with a stable key, on house.setup_state.asks ──

/** What a question is about: how the setup's confirm step ranks and words it. */
export type AskKind = "box" | "who" | "word" | "plate" | "allergy" | "fast" | "health" | "visit" | "feedback" | "fallback" | "held";
/** One question for the family. Open while it has no `closed_at`. `asked_at`: when it was handed out to be asked (markAsked);
 *  a family reply after that closes it, whatever the reply says ("I already told you" too): it is never asked again. */
export type OpenAsk = { key: string; text: string; kind: AskKind; asked_at?: string; closed_at?: string;
  /** The keys of the asks merged into this one's question (several new people in one turn): handed out with it. */ also?: string[] };
/** A question as a reader makes it, before it is kept. */
export type NewAsk = Pick<OpenAsk, "key" | "text" | "kind">;

const ASK_KINDS: readonly AskKind[] = ["box", "who", "word", "plate", "allergy", "fast", "health", "visit", "feedback", "fallback", "held"];
const plain = (s: string): string => s.toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** The key of a question no reader gave one: its kind and its words. */
export const askKey = (kind: AskKind, subject: string): string => `${kind}:${plain(subject)}`;

/** The kept questions, read tolerantly: a question kept before keys (a plain string) is a fallback keyed by its words. */
export function asksIn(v: unknown): OpenAsk[] {
  if (!Array.isArray(v)) return [];
  const out: OpenAsk[] = [];
  for (const x of v) {
    const a: OpenAsk | null = typeof x === "string" ? (x.trim() ? { key: askKey("fallback", x), text: x.trim(), kind: "fallback" } : null)
      : x && typeof x === "object" && typeof (x as OpenAsk).key === "string" && typeof (x as OpenAsk).text === "string"
        ? { key: (x as OpenAsk).key, text: (x as OpenAsk).text, kind: ASK_KINDS.includes((x as OpenAsk).kind) ? (x as OpenAsk).kind : "fallback",
          ...(typeof (x as OpenAsk).asked_at === "string" ? { asked_at: (x as OpenAsk).asked_at } : {}),
          ...(typeof (x as OpenAsk).closed_at === "string" ? { closed_at: (x as OpenAsk).closed_at } : {}) } : null;
    if (a && !out.some((y) => y.key === a.key)) out.push(a);
  }
  return out;
}
const setupStateOf = (db: Db): { id: string; state: Record<string, unknown> } => {
  const row = db.select({ id: house.id, setup_state: house.setup_state }).from(house).get();
  if (!row) return { id: "", state: {} };
  try { const v = JSON.parse(row.setup_state ?? "null"); return { id: row.id, state: v && typeof v === "object" && !Array.isArray(v) ? v : {} }; } catch { return { id: row.id, state: {} }; }
};
/** Every question kept, open and closed. */
export const asksOf = (db: Db): OpenAsk[] => asksIn(setupStateOf(db).state.asks);
/** The questions still open. */
export const openAsks = (db: Db): OpenAsk[] => asksOf(db).filter((a) => !a.closed_at);
/** The kept questions changed, read and written in one step on the state as it is now. */
export function patchAsks(db: Db, patch: (now: OpenAsk[]) => OpenAsk[], by = "app"): OpenAsk[] {
  const { id, state } = setupStateOf(db);
  if (!id) return [];
  const was = asksIn(state.asks), next = patch(was);
  if (JSON.stringify(next) === JSON.stringify(state.asks ?? [])) return next;
  db.update(house).set({ setup_state: JSON.stringify({ ...state, asks: next }), updated_at: new Date().toISOString(), updated_by: by }).where(eq(house.id, id)).run();
  return next;
}
/** The new questions kept: a key kept before (open or closed) is never made again, so a closed question is never re-derived;
 *  an open one not yet asked takes the newest words. `drop`: open questions not yet asked that this reader no longer finds
 *  (their answer came some other way) are let go. */
export function recordAsks(db: Db, asks: NewAsk[], opts: { drop?: (a: OpenAsk) => boolean; by?: string } = {}): OpenAsk[] {
  return patchAsks(db, (now) => {
    const given = new Map(asks.map((a) => [a.key, a]));
    const kept = now.filter((a) => a.closed_at || a.asked_at || given.has(a.key) || !opts.drop?.(a))
      .map((a) => (!a.closed_at && !a.asked_at && given.has(a.key) ? { ...a, text: given.get(a.key)!.text, kind: given.get(a.key)!.kind } : a));
    for (const a of asks) if (!kept.some((x) => x.key === a.key)) kept.push({ key: a.key, text: a.text, kind: a.kind });
    return kept;
  }, opts.by);
}
/** The questions handed out to be asked now (the setup focus's confirm step; update's confirm after setup). */
export function markAsked(db: Db, keys: string[], at: string = new Date().toISOString()): void {
  const ks = new Set(keys);
  patchAsks(db, (now) => now.map((a) => (ks.has(a.key) && !a.asked_at && !a.closed_at ? { ...a, asked_at: at } : a)));
}
/** A family reply came after these were asked: each asked question still open is closed (a held change closes only when its
 *  answer releases it: update.ts). */
export function closeAsked(db: Db, at: string = new Date().toISOString()): void {
  patchAsks(db, (now) => now.map((a) => (a.asked_at && !a.closed_at && a.kind !== "held" && a.asked_at <= at ? { ...a, closed_at: at } : a)));
}
/** These questions closed now, asked or not (a held change released, a question answered some other way). */
export function closeAsks(db: Db, keys: string[], at: string = new Date().toISOString()): void {
  const ks = new Set(keys);
  patchAsks(db, (now) => now.map((a) => (ks.has(a.key) && !a.closed_at ? { ...a, closed_at: at } : a)));
}

// ── The plate questions (score/plates.ts plateIdOf): each meal's plate of a kind asked once, by the setup or by a plan ──

/** A plate question handed out now, kept closed by its plate id: never handed out as a confirm, never asked again. */
export function recordPlateAsked(db: Db, ids: string[], text: string, at: string = new Date().toISOString()): void {
  const fresh = [...new Set(ids)].filter((id) => !asksOf(db).some((a) => a.key === id));
  if (!fresh.length) return;
  patchAsks(db, (now) => [...now, ...fresh.map((key) => ({ key, text, kind: "plate" as const, asked_at: at, closed_at: at }))]);
}
/** The plate ids asked before `before` (all when not given). */
export function platesAsked(db: Db, before?: string): Set<string> {
  return new Set(asksOf(db).filter((a) => a.kind === "plate" && a.key.startsWith("plate:") && !!a.asked_at && (!before || a.asked_at < before)).map((a) => a.key));
}
