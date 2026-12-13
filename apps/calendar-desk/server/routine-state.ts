// Whether the owner has each of this app's routines on, and meeting prep's settings. Flock says it two ways: initialize
// (every Flock start, app update and new account) lists the routines that are on, and is the whole answer; a tick names a
// routine whose daily time came, which only Flock does for a routine that is on. Flock never tells the app when the owner
// turns one off, so a routine not heard of for a day and a half (its daily tick, plus Flock's catch-up for a missed one)
// reads as off.
import { getCursor, setCursor } from "./store";

export const MEETING_PREP = "meeting-prep";
export const EVENT_PLANNING = "event-planning";
const ROUTINES = [MEETING_PREP, EVENT_PLANNING];
const CURSOR = "routines";
const UNHEARD_OFF_MS = 40 * 3600_000;

export interface PrepConfig { windowMinutes: number; skipAllDay: boolean }
export function readPrepConfig(filter: Record<string, unknown> | undefined): PrepConfig {
  const raw = filter ?? {};
  return { windowMinutes: typeof raw.windowMinutes === "number" && raw.windowMinutes > 0 ? raw.windowMinutes : 30, skipAllDay: raw.skipAllDay !== false };
}
export interface RoutineState { prepEnabled: boolean; prepCfg: PrepConfig; planEnabled: boolean }

type Entry = { on: boolean; at: number; filter: Record<string, unknown> };
type Stored = Record<string, Partial<Entry>>;
function readStored(): Stored {
  try { const v = JSON.parse(getCursor(CURSOR) || "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}

/** The routine's manifest id ("meeting-prep"). On the wire `id` is the instance UUID and `appRoutineId` the manifest id. */
export const routineKey = (r: { id: string; appRoutineId?: string | null }) => r.appRoutineId ?? r.id;

/** initialize's list of the routines that are on: each of ours is on exactly when listed. No list leaves what is known. */
export function storeEnabledRoutines(ids: string[] | undefined, now = Date.now()): void {
  if (!Array.isArray(ids)) return;
  const s = readStored();
  for (const id of ROUTINES) s[id] = { on: ids.includes(id), at: now, filter: s[id]?.filter ?? {} };
  setCursor(CURSOR, JSON.stringify(s));
}

/** A tick names only routines that are on (their daily time came, or Run now): each is on, with its settings. */
export function storeRoutineState(readRoutines: ReadonlyArray<{ id: string; appRoutineId?: string | null; trigger: unknown }>, now = Date.now()): void {
  const s = readStored();
  for (const r of readRoutines) s[routineKey(r)] = { on: true, at: now, filter: (r.trigger as { filter?: Record<string, unknown> } | null)?.filter ?? {} };
  setCursor(CURSOR, JSON.stringify(s));
}

export function readRoutineState(now = Date.now()): RoutineState {
  const s = readStored();
  const on = (id: string) => s[id]?.on === true && typeof s[id]!.at === "number" && now - s[id]!.at! < UNHEARD_OFF_MS;
  return { prepEnabled: on(MEETING_PREP), prepCfg: readPrepConfig(s[MEETING_PREP]?.filter), planEnabled: on(EVENT_PLANNING) };
}
