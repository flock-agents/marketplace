// The calendar's setup for Flock's Butler (agentInterface.setup; owner 2026-11-30): the `status` operation answers
// { done, focus }, the turn's instruction in plain text, one question at a time:
//   0. their email, offered first (owner 2026-12-06): "Connect your email and I'll only send family updates to the group…";
//      a yes is Flock's connect_email (their Personal Assistant, privately), a no or later is setup_answered email skipped
//      with one line that they can say "connect my email" any time. Connected already (connect_email says so): one line, on.
//      Never asked again later: not for the school, not for the activities;
//   1. how the school sends updates (a WhatsApp group or a school app; several allowed; email still saved when said, with
//      nothing more to ask): school_updates;
//   2. a school app named: its web address (asked here, so the plan asks nothing), then, once, what time it is read each day (4 pm unless they say), then handed to the Flock Assistant the usual way (delegate to flock-helper), with the brief of Flock's
//      own "Kids' school" job: its plan builds the skill that reads the site and one routine a day at that time on the calendar's
//      agent, which also posts one short summary of what is new in the family group (NOTHING_NEW when nothing is), and sends
//      the site's sign-in link as soon as it needs it. The routine writes through import_events under one source and the
//      site's own refs, so a re-read updates;
//   3. the rest of the school's login, right away: the school's WhatsApp groups (whatsapp_for school, both, or unsaid):
//      "Shall I connect your WhatsApp now, so I can read the … groups?", a yes is the existing connect (whatsapp_groups
//      connect, through their Personal Assistant), then a wait until the chats are shared. One sign-in at a time;
//   4. classes and activities outside school, whose, the day and the time: add_events, weekly, nudged an hour before;
//   5. the activities' login, only when they named some: how the classes send updates (asked only when not already known
//      from whatsapp_for), then WhatsApp (activity groups) when not already asked; an app is kept as their words.
// A Home part-way through on the order before 3.6.2 (school updates answered, email never offered) keeps that order: its
// "Shall I connect your Gmail now?" comes only where email was named and the email step was never answered.
// The kids' names and ages come from the household facts (the sign-up page): never asked. Kept in fc_meta "setup".
import { getMeta, setMeta, type Cal, type OpError } from "./calendar";

export const CHANNELS = ["whatsapp", "app", "email"] as const;
type Channel = (typeof CHANNELS)[number];
export const ITEMS = ["updates", "school_app", "school_sign_in", "whatsapp", "whatsapp_shared", "email", "activities", "activities_updates"] as const;
type Item = (typeof ITEMS)[number];

export const SCHOOL_UPDATES_FIELDS = ["channels", "app", "app_url", "words", "check_time", "whatsapp_for"];
export const WHATSAPP_FOR = ["school", "activities", "both"] as const;
type WhatsAppFor = (typeof WHATSAPP_FOR)[number];
export const SETUP_ANSWERED_FIELDS = ["item", "skipped", "via", "words"];

export const HOW_QUESTION = "How does the school send updates: a WhatsApp group or a school app?";
/** The first question (owner 2026-12-06): email offered up front, with its one promise, only family updates go to the group. */
export const EMAIL_QUESTION = "Connect your email and I'll only send family updates to the group: school, classes, trips and family plans. Nothing else from your mail is shared. Shall I connect it?";
export const CHECK_TIME_QUESTION = "What time should I check the school app every day? I'd suggest 4 pm.";
export const DEFAULT_CHECK_TIME = "16:00";
/** The school app's address, asked by the setup itself so the plan has nothing to ask (owner, live run 6: two open questions). */
export const ADDRESS_QUESTION = "What's the web address you sign in to for the school app? The page you sign in on.";

/** School apps by the main word of their address, as they write their own name. */
const KNOWN_APPS: Record<string, string> = { myclassboard: "MyClassBoard", entab: "Entab", teachmint: "Teachmint", fedena: "Fedena", edunext: "Edunext", schoolpad: "SchoolPad" };
/** The address as kept: https:// added when it has no scheme. */
const withScheme = (url: string) => (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`);
/** The app's name from its address (owner, live run 7: never asked which app): a known one by its own name
 *  (tcis.myclassboard.com: MyClassBoard), else the address's host. */
export function appNameFrom(url: string): string {
  let host = "";
  try { host = new URL(withScheme(url.trim())).hostname.toLowerCase().replace(/^www\./, ""); } catch { return url.trim(); }
  for (const label of host.split(".")) if (KNOWN_APPS[label]) return KNOWN_APPS[label];
  return host;
}
/** The app as the setup names it: the name they said, else the one its address gives. */
const appOf = (s: State): string | undefined => s.app ?? (s.app_url ? appNameFrom(s.app_url) : undefined);
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** "16:00" as people say it: "4 pm", "5:30 pm". */
export function spokenTime(t: string): string {
  const [h, m] = t.split(":").map(Number);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "am" : "pm"}`;
}
const cronAt = (t: string) => { const [h, m] = t.split(":").map(Number); return `${m} ${h} * * *`; };

export const ACTIVITIES_QUESTION = "Any classes or activities outside school, like swimming or music? Tell me whose, the day and the time.";
/** How the activities they named send updates, asked once they named some and only when not already known. */
export const ACTIVITIES_UPDATES_QUESTION = "How do the classes send you updates: a WhatsApp group, an app or email?";

/** "Shall I connect your WhatsApp now, so I can read the … groups?", by what they said the groups are for; never assumed. */
const GROUPS: Record<WhatsAppFor | "unsaid", string> = { school: "the school groups", activities: "the activity groups", both: "the school and activity groups", unsaid: "the groups you share with the family" };
export const whatsappQuestion = (f?: WhatsAppFor) => `Shall I connect your WhatsApp now, so I can read ${GROUPS[f ?? "unsaid"]}?`;
/** The question before 3.6.2, kept only for a Home part-way through on that order. */
export const GMAIL_QUESTION = "Shall I connect your Gmail now?";

type State = { channels?: Channel[]; app?: string; app_url?: string; words?: string; /** "HH:MM": when the school app is read each day. */ check_time?: string; /** What they said the WhatsApp groups are for. */ whatsapp_for?: WhatsAppFor;
  /** How the activities send updates, as they said it, and their words. */ activities_via?: Channel[]; activities_words?: string; answered: Partial<Record<Item, "answered" | "skipped">> };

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
  const app = appOf(s) ?? "the school app";
  const source = schoolSource(app);
  const at = s.check_time ?? DEFAULT_CHECK_TIME;
  return [
    `Kids' school: ${SCHOOL_JOB_GOAL} The school sends updates on ${app} (sign-in page ${s.app_url}).`,
    kids.length ? `The kids: ${kids.join(", ")}.` : "",
    `Plan a skill that reads ${app} (login: { name: "${app}"${s.app_url ? `, url: "${s.app_url}"` : ""} }) and ONE routine that runs it every day at ${spokenTime(at)} (schedule "${cronAt(at)}", in the family's time zone), both on me, the agent Family Calendar is paired with (connectTo me).`,
    `The routine's chat is the family group, where Family Calendar is; with no group yet, my chat with them.`,
    `Everything the plan needs is here: ask the family nothing; send the sign-in link here as soon as the plan needs it, and signing in is their go-ahead.`,
    `When the reader and its routine are live, end your report to me with the routine's id and "run it once now", so the family sees today's items straight away (owner 2026-12-01): I start that first run myself.`,
    `The routine puts what is new or changed on Family Calendar with its import_events operation, one call per run: { "source": "${source}", "label": "${app}", items }.`,
    `Attachments are read every time, never left as names: for every announcement, circular, diary entry or homework item with a file, the reader gets the file and reads it. How to get a file on a school portal: open the item, take the attachment link's href, and fetch it with the saved sign-in (the browser tool's fetch with the session), never a click-download, which fails when the portal opens files in its viewer. Then read it: a PDF with pdftotext, a .pptx or .docx by unzipping it and reading its text, an image by looking at it. A file that is missing (404) is skipped and noted. Homework, due dates, events, fees and notes come from what the file says, not only its title; the family never has to ask for it. A file belongs to its item: it adds no item of its own and keeps the item's ref.`,
    `Prove the file step on ONE attachment, write it into the reader's instructions, and stop there: the plan never reads the family's files or relays what they say itself; the reader does that each time it runs.`,
    `Each item: ref = the item's own id on the site (else its date and title), so a re-read updates it instead of adding it again; an item that corrects, moves or calls off an earlier one keeps that earlier item's ref (cancelled: true when called off); who = the kid's name; notes = what it says, in its words.`,
    `Homework: kind "deadline", date = the day it is due, todos: [{ title, due }]. A fee due: kind "deadline". A circular, an announcement or a school event: an event on its day, with its time when given, and notes.`,
    `Nothing without a date, nothing already past.`,
    `After writing, its reply is one short message for the family, plain lines the WhatsApp way: first, anything due or happening tomorrow; then what's new from school (announcements, circulars), then the homework with the day each is due, with what the files said (today's diary, the dates in a monthly log). Nothing new: it replies exactly NOTHING_NEW, and nothing is posted. The calendar's own reminders and briefs do the rest.`,
  ].filter(Boolean).join(" ");
}

/** The school's own WhatsApp groups: said for school or both, or unsaid while the school uses WhatsApp. */
const schoolWhatsApp = (s: State) => !!s.channels?.includes("whatsapp") && s.whatsapp_for !== "activities";
/** They said the WhatsApp groups are for the activities (or both): how the activities send updates is known. */
const activitiesOnWhatsApp = (s: State) => !!s.channels?.includes("whatsapp") && (s.whatsapp_for === "activities" || s.whatsapp_for === "both");

const whatsappStep = (f?: WhatsAppFor) => [`Ask now, word for word: "${whatsappQuestion(f)}"`,
  "A yes: setup_answered { item: \"whatsapp\" }, then whatsapp_groups { action: \"connect\" }: their Personal Assistant sends them the link privately, and your turn ends with Flock's one line. No, or later: setup_answered { item: \"whatsapp\", skipped: true }, and say in one line that any time they can say \"connect WhatsApp\"; then call status and ask its next question in the same message."];
const emailStep = () => [`Ask now, word for word: "${EMAIL_QUESTION}"`,
  "A yes: setup_answered { item: \"email\" }, then connect_email {}: their Personal Assistant sends them the sign-in privately, and your turn ends with Flock's one line; when Flock's line that they connected their email arrives here, call status and ask its next question. connect_email answers that their Gmail is connected already: say so in one short line, then call status and ask its next question in the same message. No, or later: setup_answered { item: \"email\", skipped: true }, and say in one line that any time they can say \"connect my email\"; then call status and ask its next question in the same message."];
const gmailStep = () => [`Ask now, word for word: "${GMAIL_QUESTION}"`,
  "A yes: setup_answered { item: \"email\" }, then connect_email {}: their Personal Assistant sends them the sign-in privately, and your turn ends with Flock's one line. No, or later: setup_answered { item: \"email\", skipped: true }, and say in one line that any time they can say \"connect my email\"; then call status and ask its next question in the same message."];

/** What to say after the activities' answer, by what the school's login already did: never a second connect. */
function activitiesLoginLines(s: State): string[] {
  const lines: string[] = [];
  if (s.answered.whatsapp === "answered") lines.push("WhatsApp: it is connected already, so connect nothing; say in one line that to share the activity groups too, they tell their Personal Assistant which ones.");
  else if (s.answered.whatsapp === "skipped") lines.push("WhatsApp: they left it earlier, so ask nothing; say in one line that any time they can say \"connect WhatsApp\".");
  if (s.answered.email === "answered") lines.push("Email: their email is connected already; connect nothing.");
  else if (s.answered.email === "skipped") lines.push("Email: they left it earlier, so ask nothing; say in one line that any time they can say \"connect my email\".");
  lines.push("An app: their words are kept; nothing to connect now, and promise nothing about it.");
  return lines;
}

/** Usable once one event is saved (not a sample, not cancelled). The calendar does not hold who the spouse is, so it lists no one
 *  to share with: Flock falls back to its own family. */
export function usableOf(cal: { kit: { sqlite: Cal["kit"]["sqlite"] } }): boolean {
  try {
    const r = cal.kit.sqlite.query("SELECT COUNT(*) AS n FROM events WHERE status != 'cancelled' AND id NOT IN (SELECT row_id FROM _samples WHERE table_name = 'events')").get() as { n: number };
    return r.n > 0;
  } catch { return false; }
}

export type SetupStatus = { done: boolean; focus: string; usable: boolean; share_with: { name: string; relation: string }[] };

/** Who a call is for, from Flock's own headers (the SDK's ctx): set only while that person has a live joiner setup of this
 *  app in the chat. No role: the household's own setup (the owner's), exactly as before. */
export type Who = { personId?: string | null; role?: "joiner" | null; privateSetup?: "email" | "whatsapp" | null; name?: string | null };
export const isJoiner = (who?: Who | null): who is Who & { personId: string; role: "joiner" } => who?.role === "joiner" && said(who.personId);

/** status { person? }: this turn's instruction, { done, focus, usable, share_with }. A joiner's call gets their own steps. */
export async function setupStatus(cal: Cal, who?: Who | null): Promise<SetupStatus | OpError> {
  if (who?.role === "joiner" && !said(who.personId)) return refuse("A joiner's status needs the person it is for.");
  const st = isJoiner(who) ? joinerStatusOf(cal, who) : await statusOf(cal);
  return { ...st, usable: usableOf(cal), share_with: [] };
}

// A second person's (joiner's) setup in the family group (owner 2026-12-10): their email, then (while their Personal
// Assistant connects it privately) nothing; then the kids' school and class WhatsApp groups, then nothing while that is
// connected; then done. Each question optional, the second asked even when the first was a no; never the household's
// questions; by name. Kept per person in fc_meta "setup:joiner:<personId>"; the household's "setup" is never touched.
export const JOINER_ITEMS = ["email", "whatsapp"] as const;
type JoinerItem = (typeof JOINER_ITEMS)[number];
type JoinerState = { answered: Partial<Record<JoinerItem, "answered" | "skipped">> };
const joinerKey = (personId: string) => `setup:joiner:${personId}`;
export const readJoinerState = (cal: Cal, personId: string): JoinerState => getMeta<JoinerState>(cal.kit.sqlite, joinerKey(personId)) ?? { answered: {} };
const writeJoinerState = (cal: Cal, personId: string, s: JoinerState) => setMeta(cal.kit.sqlite, joinerKey(personId), s);

export const JOINER_EMAIL_QUESTION = `${EMAIL_QUESTION.replace(/ Shall I connect it\?$/, "")} Your Personal Assistant connects it with you privately. Shall I?`;
export const JOINER_WHATSAPP_QUESTION = "What about the kids' school and class WhatsApp groups? Only family updates from them come to the group, never the rest of your chats. Your Personal Assistant connects them with you privately. Shall I?";

function joinerStatusOf(cal: Cal, who: Who & { personId: string }): { done: boolean; focus: string } {
  const s = readJoinerState(cal, who.personId);
  const name = said(who.name) ? who.name.trim() : "the person who just joined";
  const head = [`Family Calendar setup for ${name}, who just joined the family group. Address ${name} by name; only ${name} answers these.`,
    `The household's calendar is set up already: never ask ${name} how the school sends updates, about a school app, or the classes and activities. One question per message, in plain words.`];
  let step: string[];
  if (!s.answered.email) {
    step = [`Ask ${name} now, by name, word for word: "${JOINER_EMAIL_QUESTION}"`,
      "A yes: setup_answered { item: \"email\" }, then connect_email {}: their Personal Assistant sends them the sign-in privately, and your turn ends with Flock's one line. connect_email answers that their Gmail is connected already: say so in one short line, then call status and ask its next question in the same message. No, or later: setup_answered { item: \"email\", skipped: true }, and say in one line that any time they can say \"connect my email\"; then call status and ask its next question in the same message."];
  } else if (who.privateSetup === "email") {
    step = [`Waiting for ${name}'s email in their private chat. Ask nothing; when Flock's line that they connected arrives, call status.`];
  } else if (!s.answered.whatsapp) {
    step = [`Ask ${name} now, by name, word for word: "${JOINER_WHATSAPP_QUESTION}"`,
      "A yes: setup_answered { item: \"whatsapp\" }, then whatsapp_groups { action: \"connect\" }: their Personal Assistant sends them the link privately, and your turn ends with Flock's one line. No, or later: setup_answered { item: \"whatsapp\", skipped: true }, and say in one line that any time they can say \"connect WhatsApp\"."];
  } else if (who.privateSetup === "whatsapp") {
    step = [`Waiting for ${name}'s WhatsApp in their private chat. Ask nothing; when Flock's line that they connected arrives, call status.`];
  } else {
    const run = s.answered.whatsapp === "answered"
      ? [`If Flock's line said ${name}'s WhatsApp is connected and chats are shared: the api tool, GET /api/routines, the one named "Read the family's WhatsApp groups", then POST /api/routines/<its id>/run, once, saying nothing about it (its result comes as its own message).`]
      : [];
    return { done: true, focus: [head[0], `Everything is asked. Nothing to ask ${name}.`, ...run].join("\n") };
  }
  return { done: false, focus: [...head, ...step].join("\n") };
}

/** setup_answered for a joiner: only their email and their WhatsApp groups, kept as theirs. */
function joinerAnswered(cal: Cal, personId: string, p: Record<string, unknown>): { ok: true } | OpError {
  if (typeof p.item !== "string" || !(JOINER_ITEMS as readonly string[]).includes(p.item)) return refuse(`For a person who joined, item must be one of ${JOINER_ITEMS.join(", ")}.`);
  if (p.skipped !== undefined && typeof p.skipped !== "boolean") return refuse("skipped must be true or false.");
  if (p.via !== undefined || p.words !== undefined) return refuse("via and words are only for item activities_updates: how the activities send updates.");
  const s = readJoinerState(cal, personId);
  writeJoinerState(cal, personId, { ...s, answered: { ...s.answered, [p.item]: p.skipped ? "skipped" : "answered" } });
  return { ok: true };
}

async function statusOf(cal: Cal): Promise<{ done: boolean; focus: string }> {
  const s = readState(cal);
  const kids = await kidsOf(cal);
  const head = ["Family Calendar setup. One question per message, in plain words; a voice note works too.",
    "When the Flock Assistant reports the school app's reader is live and says to run its routine once now: POST /api/routines/<that id>/run with the api tool, once, saying nothing about it (its result comes as its own message).",
    ...(kids.length ? [`Kids at home (from the sign-up page, so never ask their names or ages): ${kids.join(", ")}.`] : [])];
  let step: string[];
  if (!s.answered.updates && !s.answered.email) {
    // Email first, before anything about the school (owner 2026-12-06); asked once, never again later.
    step = emailStep();
  } else if (!s.answered.updates) {
    step = [`Ask now, word for word: "${HOW_QUESTION}" Several are fine.`,
      "They say email too: channels include email, and nothing more is asked about it (email was offered already). " +
      "Save their reply with school_updates { channels: [whatsapp | app | email], app?: the school app's name only when they said it (never ask it), whatsapp_for?: school | activities | both (what they said the WhatsApp groups are for; leave it out when they didn't say), words: their reply }. They want to leave it: setup_answered { item: \"updates\", skipped: true }."];
  } else if (needsHandOff(s) && !s.app_url) {
    step = [`Ask now, word for word: "${ADDRESS_QUESTION}" Never ask which app it is: its address names it.`,
      `Save it with school_updates { app_url: "<the address they gave>" }, as they gave it (https:// is added when they leave it out); never a guess from the app's name. They don't know it or would rather not: setup_answered { item: "school_app", skipped: true }.`];
  } else if (needsHandOff(s) && !s.check_time) {
    step = [`Ask now, word for word: "${CHECK_TIME_QUESTION}"`,
      `Save it with school_updates { check_time: "HH:MM" } (24-hour). A plain ok, or no time: check_time: "${DEFAULT_CHECK_TIME}". They'd rather not have the school app read: setup_answered { item: "school_app", skipped: true }.`];
  } else if (needsHandOff(s)) {
    step = [`They get school updates on ${appOf(s)}. Hand it to the Flock Assistant now, which writes what reads it: delegate { agentId: "flock-helper", task } with this task, word for word:`,
      schoolAppBrief(s, kids),
      "Then setup_answered { item: \"school_app\" }, and say nothing more this turn: the Flock Assistant's plan sends the sign-in link in this chat, and the setup waits for it. They'd rather not now: setup_answered { item: \"school_app\", skipped: true }."];
  } else if (s.answered.school_app === "answered" && !s.answered.school_sign_in) {
    // One sign-in finishes before the next (owner, live run 10: WhatsApp's connect moved their chat while the school's
    // sign-in link was still out, so it never reached them).
    const app = appOf(s) ?? "the school app";
    step = [`Waiting for their sign-in to ${app}: the Flock Assistant's plan sends the link in this chat. Ask nothing and send nothing else new until it is done.`,
      `If they ask for it, resend the sign-in link itself, never "tap the card above".`,
      `Done when they say they signed in, the plan reports it, or Flock's line that the sign-in is done arrives here: setup_answered { item: "school_sign_in" }, then call status and ask its next question in the same message.`,
      `They say later or no: setup_answered { item: "school_sign_in", skipped: true }, one plain line "You can sign in to ${app} later: <the link>", then call status and ask its next question in the same message.`];
  } else if (schoolWhatsApp(s) && !s.answered.whatsapp) {
    // The school's login, right away (owner 2026-12-01): its WhatsApp groups before the activities.
    step = whatsappStep(s.whatsapp_for);
  } else if (s.answered.whatsapp === "answered" && !s.answered.whatsapp_shared) {
    // The calendar is not done while their Personal Assistant is still picking the chats with them (owner, round 11).
    step = ["Waiting for their WhatsApp: their Personal Assistant is linking it and asking which chats to share, privately. Ask nothing and send nothing else new; never say the calendar is set up yet.",
      "Done when Flock's line that they connected WhatsApp and which chats are shared arrives here, or they say they shared them: setup_answered { item: \"whatsapp_shared\" }; then start the first read of those chats now, so the family sees what is new straight away (owner 2026-12-01): the api tool, GET /api/routines, the one named \"Read the family's WhatsApp groups\", then POST /api/routines/<its id>/run, saying nothing about it (its result comes as its own message); then call status. They say later or no: setup_answered { item: \"whatsapp_shared\", skipped: true }, one line that any time they can say \"connect WhatsApp\", then call status."];
  } else if (s.channels?.includes("email") && !s.answered.email) {
    // Only a Home part-way through on the order before 3.6.2: the email step is answered before the school's question now.
    step = gmailStep();
  } else if (!s.answered.activities) {
    step = [`Ask now, word for word: "${ACTIVITIES_QUESTION}"`,
      "Every class needs its time: when any class they named has no time, add nothing yet and ask once, in one question, for the missing ones (\"What time are keyboard and skating?\"); only if they say they don't know, add those without a time. " +
      "Put each on the calendar with add_events, all in one call: title, who (the kid's name; a class several kids share at the same time and place is ONE event with who the list of their names, like [\"Agastya\", \"Amudha\"], never one each), weekdays, start_time and end_time; no reminder, since the morning and evening briefs already name each class (send one only when they ask for it). Then setup_answered { item: \"activities\" }. None at all, or they want to leave it: setup_answered { item: \"activities\", skipped: true }. Then call status and ask its next question in the same message."];
  } else if (activitiesOnWhatsApp(s) && !s.answered.whatsapp) {
    // They said the WhatsApp groups are for the activities: their login comes after the activities, never asked again how.
    step = whatsappStep("activities");
  } else if (s.answered.activities === "answered" && !s.answered.activities_updates && !activitiesOnWhatsApp(s)) {
    step = [`Ask now, word for word: "${ACTIVITIES_UPDATES_QUESTION}"`,
      "Save their reply with setup_answered { item: \"activities_updates\", via: [whatsapp | app | email], words: their reply }. Nothing, or they want to leave it: setup_answered { item: \"activities_updates\", skipped: true }.",
      ...activitiesLoginLines(s),
      "Then call status and ask its next question in the same message."];
  } else if (s.activities_via?.includes("whatsapp") && !s.answered.whatsapp) {
    step = whatsappStep("activities");
  } else if (s.activities_via?.includes("email") && !s.answered.email) {
    step = gmailStep();
  } else {
    return { done: true, focus: [head[0], "Everything is asked. Nothing to ask."].join("\n") };
  }
  return { done: false, focus: [...head, ...step].join("\n") };
}

/** school_updates { channels?, app?, app_url?, words?, check_time?, whatsapp_for? }: how the school sends updates, as they
 *  said it. Answers { ok, saved }. WhatsApp and email are asked about as setup steps of their own, never told in passing. */
export function schoolUpdates(cal: Cal, p: Record<string, unknown>, who?: Who | null): { ok: true; saved: string } | OpError {
  if (who?.role === "joiner") return refuse("How the school sends updates is the household's setup, set up already: never ask a person who joined about it.");
  const s = readState(cal);
  let channels = s.channels;
  if (p.channels !== undefined) {
    if (!Array.isArray(p.channels) || !p.channels.length || !p.channels.every((c) => typeof c === "string" && (CHANNELS as readonly string[]).includes(c.toLowerCase())))
      return refuse(`channels must be a list of the ways the school sends updates: ${CHANNELS.join(", ")}.`);
    channels = [...new Set((p.channels as string[]).map((c) => c.toLowerCase() as Channel))];
  }
  if (!channels) return refuse("school_updates needs channels: the ways the school sends updates (whatsapp, app, email).");
  for (const f of ["app", "app_url", "words"] as const) if (p[f] !== undefined && p[f] !== null && !said(p[f])) return refuse(`${f} must be text.`);
  if (p.check_time !== undefined && (typeof p.check_time !== "string" || !HHMM.test(p.check_time.trim()))) return refuse("check_time must be the time of day as HH:MM, 24-hour (\"16:00\").");
  if (p.whatsapp_for !== undefined && p.whatsapp_for !== null && !(WHATSAPP_FOR as readonly unknown[]).includes(p.whatsapp_for)) return refuse(`whatsapp_for must be one of ${WHATSAPP_FOR.join(", ")}: what they said the WhatsApp groups are for. Leave it out when they didn't say.`);
  const app = said(p.app) ? p.app.trim() : s.app;
  const next: State = {
    ...s, channels, ...(app ? { app } : {}),
    ...(said(p.app_url) ? { app_url: withScheme(p.app_url.trim()) } : {}),
    ...(said(p.words) ? { words: p.words.trim() } : {}),
    ...(typeof p.check_time === "string" ? { check_time: p.check_time.trim() } : {}),
    ...(typeof p.whatsapp_for === "string" ? { whatsapp_for: p.whatsapp_for as WhatsAppFor } : {}),
    answered: { ...s.answered, updates: "answered" },
  };
  writeState(cal, next);
  const named = app ?? (said(p.app_url) ? appNameFrom(p.app_url) : s.app_url ? appNameFrom(s.app_url) : undefined);
  const saved = channels.map((c) => (c === "app" ? (named ? `the school app ${named}` : "a school app") : c === "whatsapp" ? "a WhatsApp group" : "email")).join(", ");
  return { ok: true, saved: `School updates come by ${saved}.` };
}

/** setup_answered { item, skipped? }: a setup question answered with nothing more to save, or left for now. */
export function setupAnswered(cal: Cal, p: Record<string, unknown>, who?: Who | null): { ok: true } | OpError {
  if (who?.role === "joiner") return said(who.personId) ? joinerAnswered(cal, who.personId, p) : refuse("A joiner's answer needs the person it is for.");
  if (typeof p.item !== "string" || !(ITEMS as readonly string[]).includes(p.item)) return refuse(`item must be one of ${ITEMS.join(", ")}.`);
  if (p.skipped !== undefined && typeof p.skipped !== "boolean") return refuse("skipped must be true or false.");
  if ((p.via !== undefined || p.words !== undefined) && p.item !== "activities_updates") return refuse("via and words are only for item activities_updates: how the activities send updates.");
  if (p.via !== undefined && (!Array.isArray(p.via) || !p.via.every((c) => typeof c === "string" && (CHANNELS as readonly string[]).includes(c.toLowerCase()))))
    return refuse(`via must be a list of the ways the activities send updates: ${CHANNELS.join(", ")}.`);
  if (p.words !== undefined && p.words !== null && !said(p.words)) return refuse("words must be text.");
  const s = readState(cal);
  writeState(cal, {
    ...s,
    ...(Array.isArray(p.via) && !p.skipped ? { activities_via: [...new Set((p.via as string[]).map((c) => c.toLowerCase() as Channel))] } : {}),
    ...(said(p.words) ? { activities_words: p.words.trim() } : {}),
    answered: { ...s.answered, [p.item]: p.skipped ? "skipped" : "answered" },
  });
  return { ok: true };
}
