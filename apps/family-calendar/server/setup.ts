// The calendar's setup for Flock's Butler (agentInterface.setup; owner 2026-11-30): the `status` operation answers
// { done, focus }, the turn's instruction in plain text, one question at a time:
//   1. how the school sends updates (a WhatsApp group, a school app, email; several allowed): school_updates;
//   2. a school app named: handed to the Flock Assistant the usual way (delegate to flock-helper), with the brief of Flock's
//      own "Kids' school" job: its plan builds the skill that reads the site and a routine on the calendar's agent, and sends
//      the site's sign-in link as soon as it needs it. The routine writes through import_events under one source and the
//      site's own refs, so a re-read updates. WhatsApp and email get one line from school_updates' answer on how each
//      reaches the calendar, and no step of their own;
//   3. classes and activities outside school, whose, the day and the time: add_events, weekly, nudged an hour before.
// The kids' names and ages come from the household facts (the sign-up page): never asked. Kept in fc_meta "setup".
import { getMeta, setMeta, type Cal, type OpError } from "./calendar";

export const CHANNELS = ["whatsapp", "app", "email"] as const;
type Channel = (typeof CHANNELS)[number];
export const ITEMS = ["updates", "school_app", "activities"] as const;
type Item = (typeof ITEMS)[number];

export const SCHOOL_UPDATES_FIELDS = ["channels", "app", "app_url", "words"];
export const SETUP_ANSWERED_FIELDS = ["item", "skipped"];

export const HOW_QUESTION = "How does the school send updates: a WhatsApp group, a school app (which one?) or email?";
export const ACTIVITIES_QUESTION = "Any classes or activities outside school, like swimming or music? Tell me whose, the day and the time.";

/** What school_updates says to the family, in one line each, for the ways that need no step here. */
const SAY: Partial<Record<Channel, string>> = {
  whatsapp: "I can read the school's WhatsApp group too, once you link your WhatsApp with your Personal Assistant: just ask me any time.",
  email: "School emails come onto the calendar from your own email through your Personal Assistant: if it isn't connected yet, send me \"Connect Gmail\".",
};

type State = { channels?: Channel[]; app?: string; app_url?: string; words?: string; answered: Partial<Record<Item, "answered" | "skipped">> };

const refuse = (error: string): OpError => ({ error, code: "APP_REFUSED", status: 400 });
const said = (v: unknown): v is string => typeof v === "string" && !!v.trim();
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const readState = (cal: Cal): State => getMeta<State>(cal.kit.sqlite, "setup") ?? { answered: {} };
const writeState = (cal: Cal, s: State) => setMeta(cal.kit.sqlite, "setup", s);

/** The kids from the household facts, "Agastya (8)"; [] when Flock gives none (an older Flock, nobody said). */
async function kidsOf(cal: Cal): Promise<string[]> {
  try {
    const h = (cal.platform() as { household?: { get(): Promise<{ ok: boolean; data?: { household?: Record<string, unknown> } }> } } | null)?.household;
    const res = h ? await h.get() : null;
    const people = res?.ok ? res.data?.household?.["household.people"] : null;
    if (!Array.isArray(people)) return [];
    return people.filter(isObj).filter((p) => p.relation === "kid" || p.group === "child").filter((p) => said(p.name))
      .map((p) => `${(p.name as string).trim()}${typeof p.age === "number" ? ` (${p.age})` : ""}`);
  } catch { return []; }
}

const needsHandOff = (s: State) => !!s.channels?.includes("app") && !s.answered.school_app;

/** The source a school app's items come under: one per app, by its name, so a changed address never doubles them. */
export const schoolSource = (app: string) => `school-app:${app.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`;

/** Flock's own "Kids' school" job's goal (server/src/onboarding-jobs.ts), word for word: the plan this hands on is that job. */
export const SCHOOL_JOB_GOAL = "Keeps track of school circulars, fees, homework and events and puts the dates in the Family Calendar.";

/** The task for the Flock Assistant: what the plan builds and how its routine writes to this calendar. */
export function schoolAppBrief(s: State, kids: string[]): string {
  const app = s.app ?? "the school app";
  const source = schoolSource(app);
  return [
    `Kids' school: ${SCHOOL_JOB_GOAL} The school sends updates on ${app} (${s.app_url ? `sign-in page ${s.app_url}` : "address not known: the plan asks for it, never a guess"}).`,
    kids.length ? `The kids: ${kids.join(", ")}.` : "",
    `Plan a skill that reads ${app} (login: { name: "${app}"${s.app_url ? `, url: "${s.app_url}"` : ""} }) and a routine that runs it twice a day, both on me, the agent Family Calendar is paired with (connectTo me).`,
    `Send the sign-in link here as soon as the plan needs it; signing in is their go-ahead.`,
    `The routine puts what is new or changed on Family Calendar with its import_events operation, one call per run: { "source": "${source}", "label": "${app}", items }.`,
    `Each item: ref = the item's own id on the site (else its date and title), so a re-read updates it instead of adding it again; an item that corrects, moves or calls off an earlier one keeps that earlier item's ref (cancelled: true when called off); who = the kid's name; notes = what it says, in its words.`,
    `Homework: kind "deadline", date = the day it is due, todos: [{ title, due }]. A fee due: kind "deadline". A circular, an announcement or a school event: an event on its day, with its time when given, and notes.`,
    `Nothing without a date, nothing already past. It never messages the family: the calendar's own reminders and briefs tell them.`,
  ].filter(Boolean).join(" ");
}

/** status { person? }: this turn's instruction, { done, focus }. */
export async function setupStatus(cal: Cal): Promise<{ done: boolean; focus: string }> {
  const s = readState(cal);
  const kids = await kidsOf(cal);
  const head = ["Family Calendar setup. One question per message, in plain words; a voice note works too.",
    ...(kids.length ? [`Kids at home (from the sign-up page, so never ask their names or ages): ${kids.join(", ")}.`] : [])];
  let step: string[];
  if (!s.answered.updates) {
    step = [`Ask now, word for word: "${HOW_QUESTION}" Several are fine.`,
      "Save their reply with school_updates { channels: [whatsapp | app | email], app?: the school app's name, words: their reply }. They want to leave it: setup_answered { item: \"updates\", skipped: true }."];
  } else if (needsHandOff(s)) {
    step = [`They get school updates on ${s.app}. Hand it to the Flock Assistant now, which writes what reads it: delegate { agentId: "flock-helper", task } with this task, word for word:`,
      schoolAppBrief(s, kids),
      "Then setup_answered { item: \"school_app\" } then call status and ask its next question in the same message; the sign-in link comes from the Flock Assistant's plan. They'd rather not now: setup_answered { item: \"school_app\", skipped: true }."];
  } else if (!s.answered.activities) {
    step = [`Ask now, word for word: "${ACTIVITIES_QUESTION}"`,
      "Put each on the calendar with add_events, all in one call: title, who (the kid's name), weekdays, start_time and end_time when said, and reminder: 60 (an hour before) unless they say otherwise. Then setup_answered { item: \"activities\" }; none, or they want to leave it: setup_answered { item: \"activities\" } (skipped: true when they leave it)."];
  } else {
    return { done: true, focus: [head[0], "Everything is asked. Nothing to ask."].join("\n") };
  }
  return { done: false, focus: [...head, ...step].join("\n") };
}

/** school_updates { channels?, app?, app_url?, words? }: how the school sends updates, as they said it. Answers { ok, saved, say? }:
 *  `say`, one line to send them now, word for word, for the ways that need no step of the setup. */
export function schoolUpdates(cal: Cal, p: Record<string, unknown>): { ok: true; saved: string; say?: string } | OpError {
  const s = readState(cal);
  let channels = s.channels;
  if (p.channels !== undefined) {
    if (!Array.isArray(p.channels) || !p.channels.length || !p.channels.every((c) => typeof c === "string" && (CHANNELS as readonly string[]).includes(c.toLowerCase())))
      return refuse(`channels must be a list of the ways the school sends updates: ${CHANNELS.join(", ")}.`);
    channels = [...new Set((p.channels as string[]).map((c) => c.toLowerCase() as Channel))];
  }
  if (!channels) return refuse("school_updates needs channels: the ways the school sends updates (whatsapp, app, email).");
  for (const f of ["app", "app_url", "words"] as const) if (p[f] !== undefined && p[f] !== null && !said(p[f])) return refuse(`${f} must be text.`);
  const app = said(p.app) ? p.app.trim() : s.app;
  if (channels.includes("app") && !app) return refuse("A school app: say which one in app (its name, as they said it).");
  const next: State = {
    ...s, channels, ...(app ? { app } : {}),
    ...(said(p.app_url) ? { app_url: p.app_url.trim() } : {}),
    ...(said(p.words) ? { words: p.words.trim() } : {}),
    answered: { ...s.answered, updates: "answered" },
  };
  writeState(cal, next);
  // A line only the first time a way is saved: a second call (the app's address) says nothing again.
  const lines = channels.filter((c) => !s.channels?.includes(c)).map((c) => SAY[c]).filter(said);
  const saved = channels.map((c) => (c === "app" ? `the school app ${app}` : c === "whatsapp" ? "a WhatsApp group" : "email")).join(", ");
  return { ok: true, saved: `School updates come by ${saved}.`, ...(lines.length ? { say: lines.join(" ") } : {}) };
}

/** setup_answered { item, skipped? }: a setup question answered with nothing more to save, or left for now. */
export function setupAnswered(cal: Cal, p: Record<string, unknown>): { ok: true } | OpError {
  if (typeof p.item !== "string" || !(ITEMS as readonly string[]).includes(p.item)) return refuse(`item must be one of ${ITEMS.join(", ")}.`);
  if (p.skipped !== undefined && typeof p.skipped !== "boolean") return refuse("skipped must be true or false.");
  const s = readState(cal);
  writeState(cal, { ...s, answered: { ...s.answered, [p.item]: p.skipped ? "skipped" : "answered" } });
  return { ok: true };
}
