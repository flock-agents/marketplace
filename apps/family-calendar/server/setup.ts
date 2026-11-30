// The calendar's setup for Flock's Butler (agentInterface.setup; owner 2026-11-30): the `status` operation answers
// { done, focus }, the turn's instruction in plain text, one question at a time:
//   1. how the school sends updates (a WhatsApp group, a school app, email, SMS; several allowed): school_updates;
//   2. a school app named: the family signs in to it with the agent's own browser sign-in (Flock's hand-off); WhatsApp, email
//      and SMS get one line from school_updates' answer on how each reaches the calendar, and no step of their own;
//   3. classes and activities outside school, whose, the day and the time: add_events, weekly.
// The kids' names and ages come from the household facts (the sign-up page): never asked. Kept in fc_meta "setup".
import { getMeta, setMeta, type Cal, type OpError } from "./calendar";

export const CHANNELS = ["whatsapp", "app", "email", "sms"] as const;
type Channel = (typeof CHANNELS)[number];
export const ITEMS = ["updates", "sign_in", "activities"] as const;
type Item = (typeof ITEMS)[number];

export const SCHOOL_UPDATES_FIELDS = ["channels", "app", "app_url", "words"];
export const SETUP_ANSWERED_FIELDS = ["item", "skipped"];

export const HOW_QUESTION = "How does the school send updates: a WhatsApp group, a school app (which one?), email or SMS?";
export const ACTIVITIES_QUESTION = "Any classes or activities outside school, like swimming or music? Tell me whose, the day and the time.";

/** What school_updates says to the family, in one line each, for the ways that need no step here. */
const SAY: Partial<Record<Channel, string>> = {
  whatsapp: "I can read the school's WhatsApp group too, once you link your WhatsApp with your Personal Assistant: just ask me any time.",
  email: "School emails come onto the calendar from your own email through your Personal Assistant: if it isn't connected yet, send me \"Connect Gmail\".",
  sms: "I can't read your SMS, but forward me the school's messages here and I'll put them on the calendar.",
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

const needsSignIn = (s: State) => !!s.channels?.includes("app") && !s.answered.sign_in;

/** status { person? }: this turn's instruction, { done, focus }. */
export async function setupStatus(cal: Cal): Promise<{ done: boolean; focus: string }> {
  const s = readState(cal);
  const kids = await kidsOf(cal);
  const head = ["Family Calendar setup. One question per message, in plain words; a voice note works too.",
    ...(kids.length ? [`Kids at home (from the sign-up page, so never ask their names or ages): ${kids.join(", ")}.`] : [])];
  let step: string[];
  if (!s.answered.updates) {
    step = [`Ask now, word for word: "${HOW_QUESTION}" Several are fine.`,
      "Save their reply with school_updates { channels: [whatsapp | app | email | sms], app?: the school app's name, words: their reply }. They want to leave it: setup_answered { item: \"updates\", skipped: true }."];
  } else if (needsSignIn(s)) {
    const where = s.app_url ? `url ${s.app_url}` : "url its sign-in page (if you don't know the address, ask them for the link they open it with, and save it with school_updates { app_url })";
    step = [`They get school updates on ${s.app}. Sign them in now so the calendar can read it: your browser, action sign_in, ${where}. Flock fills in what it has saved and hands them the sign-in.`,
      "Once they are signed in: setup_answered { item: \"sign_in\" }. They'd rather not now: setup_answered { item: \"sign_in\", skipped: true }."];
  } else if (!s.answered.activities) {
    step = [`Ask now, word for word: "${ACTIVITIES_QUESTION}"`,
      "Put each on the calendar with add_events, all in one call: title, who (the kid's name), weekdays, start_time and end_time when said. Then setup_answered { item: \"activities\" }; none, or they want to leave it: setup_answered { item: \"activities\" } (skipped: true when they leave it)."];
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
  if (!channels) return refuse("school_updates needs channels: the ways the school sends updates (whatsapp, app, email, sms).");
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
  const saved = channels.map((c) => (c === "app" ? `the school app ${app}` : c === "sms" ? "SMS" : c === "whatsapp" ? "a WhatsApp group" : "email")).join(", ");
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
