// Whether the owner has each of this app's routines on, and meeting prep's settings. initialize lists the routines that
// are on (Flock runs it at every start, app update and new account, and whenever the owner switches or edits a routine):
// that list and its routine settings are the whole answer. A tick names a routine whose daily time came, with its settings.
import type { RoutineSetting } from "@flock/app-sdk";
import { getCursor, setCursor } from "./store";

export const MEETING_PREP = "meeting-prep";
export const EVENT_PLANNING = "event-planning";
const ROUTINES = [MEETING_PREP, EVENT_PLANNING];
const CURSOR = "routines";

export interface PrepConfig { windowMinutes: number; skipAllDay: boolean }
export function readPrepConfig(filter: Record<string, unknown> | undefined): PrepConfig {
  const raw = filter ?? {};
  return { windowMinutes: typeof raw.windowMinutes === "number" && raw.windowMinutes > 0 ? raw.windowMinutes : 30, skipAllDay: raw.skipAllDay !== false };
}
export interface RoutineState { prepEnabled: boolean; prepCfg: PrepConfig; planEnabled: boolean }

type Entry = { on: boolean; filter: Record<string, unknown> };
type Stored = Record<string, Partial<Entry>>;
function readStored(): Stored {
  try { const v = JSON.parse(getCursor(CURSOR) || "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}

/** The routine's manifest id ("meeting-prep"). On the wire `id` is the instance UUID and `appRoutineId` the manifest id. */
export const routineKey = (r: { id: string; appRoutineId?: string | null }) => r.appRoutineId ?? r.id;

/** initialize's list of the routines that are on: each of ours is on exactly when listed. No list leaves what is known. */
export function storeEnabledRoutines(ids: string[] | undefined): void {
  if (!Array.isArray(ids)) return;
  const s = readStored();
  for (const id of ROUTINES) s[id] = { on: ids.includes(id), filter: s[id]?.filter ?? {} };
  setCursor(CURSOR, JSON.stringify(s));
}

/** initialize's routine rows as the owner has them now: each of ours takes its switch and its settings from there. */
export function storeRoutineSettings(settings: RoutineSetting[] | undefined): void {
  if (!Array.isArray(settings)) return;
  const s = readStored();
  for (const r of settings) if (ROUTINES.includes(r.appRoutineId)) s[r.appRoutineId] = { on: r.enabled, filter: r.values };
  setCursor(CURSOR, JSON.stringify(s));
}

/** A tick names only routines that are on (their daily time came, or Run now): each is on, with its settings. */
export function storeRoutineState(readRoutines: ReadonlyArray<{ id: string; appRoutineId?: string | null; trigger: unknown }>): void {
  const s = readStored();
  for (const r of readRoutines) s[routineKey(r)] = { on: true, filter: (r.trigger as { filter?: Record<string, unknown> } | null)?.filter ?? {} };
  setCursor(CURSOR, JSON.stringify(s));
}

export function readRoutineState(): RoutineState {
  const s = readStored();
  const on = (id: string) => s[id]?.on === true;
  return { prepEnabled: on(MEETING_PREP), prepCfg: readPrepConfig(s[MEETING_PREP]?.filter), planEnabled: on(EVENT_PLANNING) };
}
