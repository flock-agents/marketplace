// The calendar's setup for Flock's Butler (agentInterface.setup; owner 2026-11-30): the `status` operation answers
// { done, focus }, the turn's instruction in plain text, one question at a time:
//   0. their email, offered first (owner 2026-12-06), with the promise the yes is given on (EMAIL_PROMISE);
//      a yes is Flock's connect_email (their Personal Assistant, privately), a no or later is setup_answered email skipped,
//      left for later. Connected already (connect_email says so): on to the next.
//      Never asked again later: not for the school, not for the activities;
//   1. how the school sends updates (a WhatsApp group or a school app; several allowed; email still saved when said, with
//      nothing more to ask): school_updates;
//   2. a school app named: its web address (asked here, so the plan asks nothing), then, once, what time it is read each day (4 pm unless they say), then handed to the Flock Assistant the usual way (delegate to flock-helper), with the brief of Flock's
//      own "Kids' school" job: its plan builds the skill that reads the site and one routine a day at that time on the calendar's
//      agent, which also tells the family group what is worth knowing of the new things (NOTHING_NEW when nothing is), and sends
//      the site's sign-in link as soon as it needs it. The routine writes through import_events under one source and the
//      site's own refs, so a re-read updates. The hand-off is a job like any other (owner 2026-12-18): the Butler marks nothing
//      done for it; the setup goes on with its other questions, and only the Flock Assistant's own report (school_portal_result,
//      the setup's hand-back) says how it ended: connected (after one real read of the site), could not be connected, or
//      left out by the family. The person is told that once. With everything else asked and no report yet, the setup says
//      the calendar is ready and the school app is not connected yet, then waits (status `waiting`) without being done;
//   3. the rest of the school's login, right away: the school's WhatsApp groups (whatsapp_for school, both, or unsaid):
//      a yes is the existing connect (whatsapp_groups
//      connect, through their Personal Assistant), then a wait until the chats are shared. One sign-in at a time;
//   4. classes and activities outside school, whose, the day and the time: add_events, weekly, nudged an hour before;
//   5. the activities' login, only when they named some: how the classes send updates (asked only when not already known
//      from whatsapp_for), then WhatsApp (activity groups) when not already asked; an app is kept as their words.
// A Home part-way through on the order before 3.6.2 (school updates answered, email never offered) keeps that order: its
// Gmail question comes only where email was named and the email step was never answered.
// The kids' names and ages come from the household facts (the sign-up page): never asked. Kept in fc_meta "setup".
// Only a home with a child (owner 2026-12-19): steps 1 to 5 are asked only when the household facts have a child (hasChild,
// the same test as Flock's householdHasChildren). A home with none, or none known, is only the email (EMAIL_ONLY_PROMISE),
// and the setup is done once it is answered or left. A setup already on the school's questions
// (school_updates saved, or a school app job) carries on with them whatever the facts say, so a later "add my kid's
// school" while it is open still works. A joiner in such a home is asked only their email.
// Every step hands over facts, never a ready message (owner 2026-12-21): what the setup needs to know and why; the agent
// asks and tells in its own words. Only the promise a consent is given on is said exactly. What was asked is kept by item (setup_answered), never by the text that was sent.
import { getMeta, setMeta, type Cal, type OpError } from "./calendar";

export const CHANNELS = ["whatsapp", "app", "email"] as const;
type Channel = (typeof CHANNELS)[number];
// school_wait / school_result: the Butler said the waiting closing / the Flock Assistant's result to them (owner 2026-12-18);
// "school_sign_in" is gone from the list: the sign-in is the Flock Assistant's job, never the Butler's to mark.
export const ITEMS = ["updates", "school_app", "whatsapp", "whatsapp_shared", "email", "activities", "activities_updates", "school_wait", "school_result"] as const;
type Item = (typeof ITEMS)[number];

export const SCHOOL_UPDATES_FIELDS = ["channels", "app", "app_url", "words", "check_time", "whatsapp_for"];
export const WHATSAPP_FOR = ["school", "activities", "both"] as const;
type WhatsAppFor = (typeof WHATSAPP_FOR)[number];
export const SETUP_ANSWERED_FIELDS = ["item", "skipped", "via", "words"];
/** school_portal_result's fields: the setup's hand-back, the Flock Assistant's report of the school app job (owner 2026-12-18). */
export const SCHOOL_RESULT_FIELDS = ["result", "proof", "routine_id", "why"];
export const SCHOOL_RESULTS = ["connected", "failed", "dropped"] as const;
type SchoolResult = (typeof SCHOOL_RESULTS)[number];
/** The one agent whose report ends the school app job: the Flock Assistant, as Flock names the caller (x-flock-agent-id, set by
 *  Flock from the proven caller, never by the agent). */
export const FLOCK_ASSISTANT_ID = "flock-helper";

/** One question's instruction: what the setup needs to know and why, for the agent to ask in its own words. */
export const ask = (need: string, of = "") => `Ask ${of ? `${of} ` : ""}now, in your own words, this one thing: ${need}`;
/** Left for later: whether to add that they can come back to it is the agent's call. */
const leftForLater = (what: string) => `(they can ask you to connect ${what} whenever they like; mention it only if it helps)`;

export const HOW_NEED = "how the school sends updates, a WhatsApp group or a school app (several are fine), so its dates and homework reach the calendar.";
/** The promise a yes is given on, the one text that is exact: the consent is to these words. The question around it is the
 *  agent's. Only where the family was promised something; the household's own WhatsApp and Gmail questions carry none. */
const promise = (text: string) => `Say this promise with it, word for word: "${text}" The rest of the question is yours to word.`;
/** The first question (owner 2026-12-06): email offered up front, with its one promise, only family updates go to the group. */
export const EMAIL_PROMISE = "I'll only send family updates to the group: school, classes, trips and family plans. Nothing else from your mail is shared.";
/** The one question for a home with no child (owner 2026-12-19): their email, for reminders and important updates. */
export const EMAIL_ONLY_PROMISE = "I'll pull reminders and important updates from it into the family calendar. Nothing else from your mail is shared.";
export const CHECK_TIME_NEED = "what time the school app should be read every day; you suggest 4 pm, after school.";
export const DEFAULT_CHECK_TIME = "16:00";
/** The school app's address, asked by the setup itself so the plan has nothing to ask (owner, live run 6: two open questions). */
export const ADDRESS_NEED = "the web address of the page they sign in on for the school app, so it can be read for them.";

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

export const ACTIVITIES_NEED = "whether there are classes or activities outside school (swimming or music, say): whose, the day and the time of each, so they are on the calendar.";
/** How the activities they named send updates, asked once they named some and only when not already known. */
export const ACTIVITIES_UPDATES_NEED = "how those classes send them updates (a WhatsApp group, an app or email), so a changed class reaches the calendar.";

/** Which groups WhatsApp would be read for, by what they said the groups are for; never assumed. */
const GROUPS: Record<WhatsAppFor | "unsaid", string> = { school: "the school groups", activities: "the activity groups", both: "the school and activity groups", unsaid: "the groups they share with the family" };
export const whatsappNeed = (f?: WhatsAppFor) => `whether to connect their WhatsApp now, so you can read ${GROUPS[f ?? "unsaid"]}.`;
export const EMAIL_NEED = "whether to connect their email.";
/** The question before 3.6.2, kept only for a Home part-way through on that order. */
export const GMAIL_NEED = "whether to connect their Gmail now.";

/** The school app job handed to the Flock Assistant: running from the hand-off until its report (owner 2026-12-18). */
type SchoolJob = { state: "running" | SchoolResult; at: number; proof?: string; routine_id?: string; why?: string };
type State = { channels?: Channel[]; app?: string; app_url?: string; words?: string; /** "HH:MM": when the school app is read each day. */ check_time?: string; /** What they said the WhatsApp groups are for. */ whatsapp_for?: WhatsAppFor;
  /** How the activities send updates, as they said it, and their words. */ activities_via?: Channel[]; activities_words?: string; school_job?: SchoolJob;
  answered: Partial<Record<Item | "school_sign_in", "answered" | "skipped">> };

const refuse = (error: string): OpError => ({ error, code: "APP_REFUSED", status: 400 });
const said = (v: unknown): v is string => typeof v === "string" && !!v.trim();
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const readState = (cal: Cal): State => getMeta<State>(cal.kit.sqlite, "setup") ?? { answered: {} };
const writeState = (cal: Cal, s: State) => setMeta(cal.kit.sqlite, "setup", s);

/** The household facts Flock gives (platform.household.get); null when it gives none (an older Flock, or it failed). */
async function householdOf(cal: Cal): Promise<Record<string, unknown> | null> {
  try {
    const h = (cal.platform() as { household?: { get(): Promise<{ ok: boolean; data?: { household?: Record<string, unknown> } }> } } | null)?.household;
    const res = h ? await h.get() : null;
    return res?.ok && isObj(res.data?.household) ? res.data!.household! : null;
  } catch { return null; }
}

/** The kids from the household facts, "Agastya (8)"; [] when Flock gives none (an older Flock, nobody said). */
function kidsIn(household: Record<string, unknown> | null): string[] {
  const people = household?.["household.people"];
  if (!Array.isArray(people)) return [];
  return people.filter(isObj).filter((p) => p.relation === "kid" || p.group === "child").filter((p) => said(p.name))
    .map((p) => `${(p.name as string).trim()}${typeof p.age === "number" ? ` (${p.age})` : ""}`);
}

const KID_WORDS = new Set(["kid", "kids", "child", "children", "son", "daughter"]);
const lower = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");
/** Whether the household facts have a child (owner 2026-12-19), as Flock's householdHasChildren (app-setup/household.ts)
 *  reads them: household.children names someone, or someone in household.people has group "child", a kid relation, or
 *  is under 18. No facts: no child. Pure. */
export function hasChild(household: Record<string, unknown> | null): boolean {
  if (!household) return false;
  const children = household["household.children"];
  if (Array.isArray(children) && children.length > 0) return true;
  const people = household["household.people"];
  return Array.isArray(people) && people.filter(isObj).some((p) => lower(p.group) === "child" || KID_WORDS.has(lower(p.relation)) || (typeof p.age === "number" && p.age < 18));
}

/** The setup is on the school's questions already (school_updates saved, or a school app job): it carries on with them. */
const onSchoolPath = (s: State) => !!s.answered.updates || !!s.channels?.length || !!s.school_job;

const needsHandOff = (s: State) => !!s.channels?.includes("app") && !s.answered.school_app;
/** The school app job as it stands: a hand-off from before 4.4.1-beta.4 (school_app answered, no job kept) is running. */
const jobOf = (s: State): SchoolJob | null => s.school_job ?? (s.answered.school_app === "answered" ? { state: "running", at: 0 } : null);
const jobRunning = (s: State) => jobOf(s)?.state === "running";
/** A result the person has not been told yet. */
const resultUntold = (s: State) => { const j = jobOf(s); return !!j && j.state !== "running" && !s.answered.school_result; };

/** What there is to tell when the Flock Assistant reports (owner 2026-12-18): the facts, told once in the agent's own words. */
export function schoolResultFacts(app: string, job: Pick<SchoolJob, "state" | "why">, at?: string): string {
  if (job.state === "connected") return `${app} is connected; it is read every day at ${spokenTime(at ?? DEFAULT_CHECK_TIME)} and anything new goes on the calendar.`;
  if (job.state === "failed") return `${app} could not be connected, so its updates will not come to the calendar.${job.why ? ` The reason reported to you (put it plainly, or leave it out when it is only technical): ${job.why}` : ""}`;
  return `${app} is left out, as they asked, so its updates will not come to the calendar.`;
}
/** Where things stand while the school app job has no result yet (owner 2026-12-18): the calendar is ready, the school app is not. */
export const waitingFacts = (app: string) => `the family calendar is ready; ${app} is not connected yet, and you will hear here how it went. Never say everything is set up.`;

/** The source a school app's items come under: one per app, by its name, so a changed address never doubles them. */
export const schoolSource = (app: string) => `school-app:${app.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`;

/** Flock's own "Kids' school" job's goal (server/src/onboarding-jobs.ts), word for word: the plan this hands on is that job. */
export const SCHOOL_JOB_GOAL = "Keeps track of school circulars, fees, homework and events and puts the dates in the Family Calendar.";

/** The task for the Flock Assistant: what the plan builds and how its routine writes to this calendar. */
export function schoolAppBrief(s: State, kids: string[], appId = "family-calendar"): string {
  const app = appOf(s) ?? "the school app";
  const source = schoolSource(app);
  const at = s.check_time ?? DEFAULT_CHECK_TIME;
  return [
    `Kids' school: ${SCHOOL_JOB_GOAL} The school sends updates on ${app} (sign-in page ${s.app_url}).`,
    kids.length ? `The kids: ${kids.join(", ")}.` : "",
    `Plan a skill that reads ${app} (login: { name: "${app}"${s.app_url ? `, url: "${s.app_url}"` : ""} }) and ONE routine that runs it every day at ${spokenTime(at)} (schedule "${cronAt(at)}", in the family's time zone), both on me, the agent Family Calendar is paired with (connectTo me).`,
    `The routine's chat is the family group, where Family Calendar is; with no group yet, my chat with them.`,
    `Everything the plan needs is here: ask the family nothing; send the sign-in link here as soon as the plan needs it, and signing in is their go-ahead.`,
    // The job's own ending (owner 2026-12-18): the Flock Assistant reports how it ended to the app, and only that marks it.
    `This is a job Family Calendar's setup handed you, and it ends with your report to Family Calendar, before your final reply: the api tool, POST /api/apps/${appId}/ops/school_portal_result, with { "result": "connected", "proof": "<one item the reader itself read from ${app}: its title and date>", "routine_id": "<the routine's id>" } ONLY once the reader is live and has read ${app} for real once (signed in, not a guess); { "result": "failed", "why": "<why>" } when it can't be made to work; { "result": "dropped" } when the family left it out or set it aside. Once it hears "connected", the first run is started for the family (start none yourself), so they see today's items straight away.`,
    `The routine puts what is new or changed on Family Calendar with its import_events operation, one call per run: { "source": "${source}", "label": "${app}", items }.`,
    `Attachments are read every time, never left as names: for every announcement, circular, diary entry or homework item with a file, the reader gets the file and reads it. How to get a file on a school portal: open the item, take the attachment link's href, and fetch it with the saved sign-in (the browser tool's fetch with the session), never a click-download, which fails when the portal opens files in its viewer. Then read it: a PDF with pdftotext, a .pptx or .docx by unzipping it and reading its text, an image by looking at it. A file that is missing (404) is skipped and noted. Homework, due dates, events, fees and notes come from what the file says, not only its title; the family never has to ask for it. A file belongs to its item: it adds no item of its own and keeps the item's ref.`,
    `Prove the file step on ONE attachment, write it into the reader's instructions, and stop there: the plan never reads the family's files or relays what they say itself; the reader does that each time it runs.`,
    `Each item: ref = the item's own id on the site (else its date and title), so a re-read updates it instead of adding it again; an item that corrects, moves or calls off an earlier one keeps that earlier item's ref (cancelled: true when called off); who = the kid's name; notes = what it says, in its words.`,
    `Homework: kind "deadline", date = the day it is due, todos: [{ title, due }]. A fee due: kind "deadline". A circular, an announcement or a school event: an event on its day, with its time when given, and notes.`,
    `Nothing without a date, nothing already past.`,
    `After writing, its reply is what the family sees, so the agent decides what in it is worth telling them and how: what is due or happening tomorrow, what is new from school, homework with the day each is due, what the files said (today's diary, the dates in a monthly log). Names, dates, times and amounts are never changed. Nothing new, or nothing worth telling: it replies exactly NOTHING_NEW, and nothing is posted. The calendar's own reminders and briefs do the rest.`,
  ].filter(Boolean).join(" ");
}

/** The school's own WhatsApp groups: said for school or both, or unsaid while the school uses WhatsApp. */
const schoolWhatsApp = (s: State) => !!s.channels?.includes("whatsapp") && s.whatsapp_for !== "activities";
/** They said the WhatsApp groups are for the activities (or both): how the activities send updates is known. */
const activitiesOnWhatsApp = (s: State) => !!s.channels?.includes("whatsapp") && (s.whatsapp_for === "activities" || s.whatsapp_for === "both");

const whatsappStep = (f?: WhatsAppFor) => [ask(whatsappNeed(f)),
  "A yes: setup_answered { item: \"whatsapp\" }, then whatsapp_groups { action: \"connect\" }: their Personal Assistant sends them the link privately, and your turn ends with Flock's one line. No, or later: setup_answered { item: \"whatsapp\", skipped: true } " + leftForLater("WhatsApp") + "; then call status and ask its next question in the same message."];
const emailStep = () => [ask(EMAIL_NEED), promise(EMAIL_PROMISE),
  "A yes: setup_answered { item: \"email\" }, then connect_email {}: their Personal Assistant sends them the sign-in privately, and your turn ends with Flock's one line; when Flock's line that they connected their email arrives here, call status and ask its next question. connect_email answers that their Gmail is connected already: tell them so if they would want to know, then call status and ask its next question in the same message. No, or later: setup_answered { item: \"email\", skipped: true } " + leftForLater("their email") + "; then call status and ask its next question in the same message."];
const gmailStep = () => [ask(GMAIL_NEED),
  "A yes: setup_answered { item: \"email\" }, then connect_email {}: their Personal Assistant sends them the sign-in privately, and your turn ends with Flock's one line. No, or later: setup_answered { item: \"email\", skipped: true } " + leftForLater("their email") + "; then call status and ask its next question in the same message."];

/** What to say after the activities' answer, by what the school's login already did: never a second connect. */
function activitiesLoginLines(s: State): string[] {
  const lines: string[] = [];
  if (s.answered.whatsapp === "answered") lines.push("WhatsApp: it is connected already, so connect nothing. To share the activity groups too, they tell their Personal Assistant which ones: they need to know that.");
  else if (s.answered.whatsapp === "skipped") lines.push("WhatsApp: they left it earlier, so ask nothing " + leftForLater("WhatsApp") + ".");
  if (s.answered.email === "answered") lines.push("Email: their email is connected already; connect nothing.");
  else if (s.answered.email === "skipped") lines.push("Email: they left it earlier, so ask nothing " + leftForLater("their email") + ".");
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

/** `waiting` (owner 2026-12-18): everything is asked and the closing said; the setup waits only on the school app job's report,
 *  so Flock sends no nudge for it and it stands aside for another app's setup. Never with done. */
export type SetupStatus = { done: boolean; focus: string; usable: boolean; share_with: { name: string; relation: string }[]; waiting?: boolean };

/** Who a call is for, from Flock's own headers (the SDK's ctx): set only while that person has a live joiner setup of this
 *  app in the chat. No role: the household's own setup (the owner's), exactly as before. */
export type Who = { personId?: string | null; role?: "joiner" | null; privateSetup?: "email" | "whatsapp" | null; name?: string | null };
export const isJoiner = (who?: Who | null): who is Who & { personId: string; role: "joiner" } => who?.role === "joiner" && said(who.personId);

/** status { person? }: this turn's instruction, { done, focus, usable, share_with }. A joiner's call gets their own steps. */
export async function setupStatus(cal: Cal, who?: Who | null): Promise<SetupStatus | OpError> {
  if (who?.role === "joiner" && !said(who.personId)) return refuse("A joiner's status needs the person it is for.");
  const household = await householdOf(cal);
  const st = isJoiner(who) ? joinerStatusOf(cal, who, hasChild(household)) : statusOf(cal, household);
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

const JOINER_EMAIL_PROMISE = `${EMAIL_PROMISE} Your Personal Assistant connects it with you privately.`;
export const JOINER_WHATSAPP_NEED = "whether to connect the kids' school and class WhatsApp groups too.";
export const JOINER_WHATSAPP_PROMISE = "Only family updates from them come to the group, never the rest of your chats. Your Personal Assistant connects them with you privately.";

function joinerStatusOf(cal: Cal, who: Who & { personId: string }, child = true): { done: boolean; focus: string } {
  const s = readJoinerState(cal, who.personId);
  const name = said(who.name) ? who.name.trim() : "the person who just joined";
  const head = [`Family Calendar setup for ${name}, who just joined the family group. Address ${name} by name; only ${name} answers these.`,
    `The household's calendar is set up already: never ask ${name} how the school sends updates, about a school app, or the classes and activities. One question per message, in plain words.`];
  let step: string[];
  if (!s.answered.email) {
    step = [ask(EMAIL_NEED, `${name}, by name,`), promise(JOINER_EMAIL_PROMISE),
      "A yes: setup_answered { item: \"email\" }, then connect_email {}: their Personal Assistant sends them the sign-in privately, and your turn ends with Flock's one line. connect_email answers that their Gmail is connected already: tell them so if they would want to know, then call status and ask its next question in the same message. No, or later: setup_answered { item: \"email\", skipped: true } " + leftForLater("their email") + "; then call status and ask its next question in the same message."];
  } else if (who.privateSetup === "email") {
    step = [`Waiting for ${name}'s email in their private chat. Ask nothing; when Flock's line that they connected arrives, call status.`];
  } else if (!child) {
    // No child in the household (owner 2026-12-19): no school or class groups to ask about; the email was all.
    return { done: true, focus: [head[0], `Everything is asked. Nothing to ask ${name}.`].join("\n") };
  } else if (!s.answered.whatsapp) {
    step = [ask(JOINER_WHATSAPP_NEED, `${name}, by name,`), promise(JOINER_WHATSAPP_PROMISE),
      "A yes: setup_answered { item: \"whatsapp\" }, then whatsapp_groups { action: \"connect\" }: their Personal Assistant sends them the link privately, and your turn ends with Flock's one line. No, or later: setup_answered { item: \"whatsapp\", skipped: true } " + leftForLater("WhatsApp") + "."];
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

function statusOf(cal: Cal, household: Record<string, unknown> | null): { done: boolean; focus: string; waiting?: boolean } {
  const s = readState(cal);
  // No child at home, or none known, and not on the school's questions already (owner 2026-12-19): the email only.
  if (!hasChild(household) && !onSchoolPath(s)) return emailOnlyStatus(s);
  const kids = kidsIn(household);
  const app = appOf(s) ?? "the school app";
  const head = ["Family Calendar setup. One question per message, in plain words; a voice note works too.",
    ...(jobRunning(s) ? [`${app} is with the Flock Assistant, which sends its sign-in link in this chat itself and reports back to Family Calendar when it is done. It is not connected until then: never say it is, never mark it, never ask about it.`] : []),
    ...(kids.length ? [`Kids at home (from the sign-up page, so never ask their names or ages): ${kids.join(", ")}.`] : [])];
  let step: string[];
  if (!s.answered.updates && !s.answered.email) {
    // Email first, before anything about the school (owner 2026-12-06); asked once, never again later.
    step = emailStep();
  } else if (!s.answered.updates) {
    step = [ask(HOW_NEED),
      "They say email too: channels include email, and nothing more is asked about it (email was offered already). " +
      "Save their reply with school_updates { channels: [whatsapp | app | email], app?: the school app's name only when they said it (never ask it), whatsapp_for?: school | activities | both (what they said the WhatsApp groups are for; leave it out when they didn't say), words: their reply }. They want to leave it: setup_answered { item: \"updates\", skipped: true }."];
  } else if (needsHandOff(s) && !s.app_url) {
    step = [`${ask(ADDRESS_NEED)} Never ask which app it is: its address names it.`,
      `Save it with school_updates { app_url: "<the address they gave>" }, as they gave it (https:// is added when they leave it out); never a guess from the app's name. They don't know it or would rather not: setup_answered { item: "school_app", skipped: true }.`];
  } else if (needsHandOff(s) && !s.check_time) {
    step = [ask(CHECK_TIME_NEED),
      `Save it with school_updates { check_time: "HH:MM" } (24-hour). A plain ok, or no time: check_time: "${DEFAULT_CHECK_TIME}". They'd rather not have the school app read: setup_answered { item: "school_app", skipped: true }.`];
  } else if (needsHandOff(s)) {
    // Handed over, never marked done (owner 2026-12-18): setup_answered school_app records the hand-off, the job's own
    // report (school_portal_result) is what ends it, and the setup carries on with its other questions meanwhile.
    step = [`They get school updates on ${appOf(s)}. Hand it to the Flock Assistant now, which writes what reads it: delegate { agentId: "flock-helper", task } with this task, word for word:`,
      schoolAppBrief(s, kids, cal.appId),
      `Then setup_answered { item: "school_app" } (it records the hand-off only). They need to know the sign-in link for ${app} comes in this chat; then call status and ask its next question in the same message. They'd rather not now: setup_answered { item: "school_app", skipped: true }.`];
  } else if (resultUntold(s)) {
    // The Flock Assistant's report came (owner 2026-12-18): told once, in plain words, whatever the setup was doing.
    const job = jobOf(s)!;
    const run = job.state === "connected" && job.routine_id
      ? [`Then start its first run, saying nothing about it (its result comes as its own message): the api tool, POST /api/routines/${job.routine_id}/run, once.`] : [];
    step = [`News to tell them now, once, in your own words: ${schoolResultFacts(app, job, s.check_time)}`,
      "Then setup_answered { item: \"school_result\" }.", ...run,
      "Then call status and ask its next question in the same message; when it says everything is asked, say nothing more."];
  } else if (schoolWhatsApp(s) && !s.answered.whatsapp && !jobRunning(s)) {
    // The school's login, right away (owner 2026-12-01): its WhatsApp groups before the activities. While the school app
    // job runs its sign-in link may still be on its way (live run 10: WhatsApp's connect moved their chat while it was out),
    // so the activities come first then (owner 2026-12-18: the setup carries on; they do not depend on it).
    step = whatsappStep(s.whatsapp_for);
  } else if (s.answered.whatsapp === "answered" && !s.answered.whatsapp_shared) {
    // The calendar is not done while their Personal Assistant is still picking the chats with them (owner, round 11).
    step = ["Waiting for their WhatsApp: their Personal Assistant is linking it and asking which chats to share, privately. Ask nothing and send nothing else new; never say the calendar is set up yet.",
      "Done when Flock's line that they connected WhatsApp and which chats are shared arrives here, or they say they shared them: setup_answered { item: \"whatsapp_shared\" }; then start the first read of those chats now, so the family sees what is new straight away (owner 2026-12-01): the api tool, GET /api/routines, the one named \"Read the family's WhatsApp groups\", then POST /api/routines/<its id>/run, saying nothing about it (its result comes as its own message); then call status. They say later or no: setup_answered { item: \"whatsapp_shared\", skipped: true } " + leftForLater("WhatsApp") + ", then call status."];
  } else if (s.channels?.includes("email") && !s.answered.email && !jobRunning(s)) {
    // Only a Home part-way through on the order before 3.6.2: the email step is answered before the school's question now.
    // A sign-in too, so it waits behind the activities while the school app job runs, as WhatsApp does.
    step = gmailStep();
  } else if (!s.answered.activities) {
    step = [ask(ACTIVITIES_NEED),
      "Every class needs its time: when any class they named has no time, add nothing yet and ask once, in one question, for the missing ones; only if they say they don't know, add those without a time. " +
      "Put each on the calendar with add_events, all in one call: title, who (the kid's name; a class several kids share at the same time and place is ONE event with who the list of their names, like [\"Agastya\", \"Amudha\"], never one each), weekdays, start_time and end_time; no reminder, since the morning and evening briefs already name each class (send one only when they ask for it). Then setup_answered { item: \"activities\" }. None at all, or they want to leave it: setup_answered { item: \"activities\", skipped: true }. Then call status and ask its next question in the same message."];
  } else if (activitiesOnWhatsApp(s) && !s.answered.whatsapp) {
    // They said the WhatsApp groups are for the activities: their login comes after the activities, never asked again how.
    // "both" reaches here only while the school app job runs (the school's groups waited): the question names both.
    step = whatsappStep(s.whatsapp_for === "both" ? "both" : "activities");
  } else if (s.answered.activities === "answered" && !s.answered.activities_updates && !activitiesOnWhatsApp(s)) {
    step = [ask(ACTIVITIES_UPDATES_NEED),
      "Save their reply with setup_answered { item: \"activities_updates\", via: [whatsapp | app | email], words: their reply }. Nothing, or they want to leave it: setup_answered { item: \"activities_updates\", skipped: true }.",
      ...activitiesLoginLines(s),
      "Then call status and ask its next question in the same message."];
  } else if (schoolWhatsApp(s) && !s.answered.whatsapp) {
    // The school's groups that waited for the activities while the school app job ran.
    step = whatsappStep(s.whatsapp_for);
  } else if (s.channels?.includes("email") && !s.answered.email) {
    step = gmailStep();
  } else if (s.activities_via?.includes("whatsapp") && !s.answered.whatsapp) {
    step = whatsappStep("activities");
  } else if (s.activities_via?.includes("email") && !s.answered.email) {
    step = gmailStep();
  } else if (jobRunning(s) && !s.answered.school_wait) {
    // Never "all set" while the hand-off has no result (owner 2026-12-18): the closing names the school app, once.
    step = [`Everything is asked. Close the setup now, in your own words, with where it stands: ${waitingFacts(app)}`,
      "Then setup_answered { item: \"school_wait\" }, and say nothing more."];
  } else if (jobRunning(s)) {
    return { done: false, waiting: true, focus: [head[0], head[1], `Everything is asked and they know ${app} is not connected yet. Nothing to ask or say about the setup until the Flock Assistant reports back.`].join("\n") };
  } else {
    return { done: true, focus: [head[0], "Everything is asked. Nothing to ask."].join("\n") };
  }
  return { done: false, focus: [...head, ...step].join("\n") };
}

/** A home with no child (owner 2026-12-19): their email, asked once, and the setup is done once it is answered or left. */
function emailOnlyStatus(s: State): { done: boolean; focus: string } {
  const head = "Family Calendar setup. One question per message, in plain words; a voice note works too.";
  if (s.answered.email) return { done: true, focus: [head, "Everything is asked. Nothing to ask."].join("\n") };
  return { done: false, focus: [head, "Nobody at home is a child, as far as the family said: ask nothing about a school, classes or activities.",
    ask(EMAIL_NEED), promise(EMAIL_ONLY_PROMISE),
    "A yes: setup_answered { item: \"email\" }, then connect_email {}: their Personal Assistant sends them the sign-in privately, and your turn ends with Flock's one line; that is the whole setup. connect_email answers that their Gmail is connected already: tell them so. No, or later: setup_answered { item: \"email\", skipped: true } " + leftForLater("their email") + ". Then call status: it says the setup is done."].join("\n") };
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
  // The school app's sign-in and its result are the Flock Assistant's job, ended by its own report (owner 2026-12-18).
  if (p.item === "school_sign_in") return refuse("Signing in to the school app is part of the Flock Assistant's job, and only its own report says how that went: mark nothing. Call status and ask its next question.");
  if (typeof p.item !== "string" || !(ITEMS as readonly string[]).includes(p.item)) return refuse(`item must be one of ${ITEMS.join(", ")}.`);
  if (p.skipped !== undefined && typeof p.skipped !== "boolean") return refuse("skipped must be true or false.");
  if ((p.via !== undefined || p.words !== undefined) && p.item !== "activities_updates") return refuse("via and words are only for item activities_updates: how the activities send updates.");
  if (p.via !== undefined && (!Array.isArray(p.via) || !p.via.every((c) => typeof c === "string" && (CHANNELS as readonly string[]).includes(c.toLowerCase()))))
    return refuse(`via must be a list of the ways the activities send updates: ${CHANNELS.join(", ")}.`);
  if (p.words !== undefined && p.words !== null && !said(p.words)) return refuse("words must be text.");
  const s = readState(cal);
  const job = jobOf(s);
  if (p.item === "school_app" && job && job.state === "running")
    return refuse("The school app is with the Flock Assistant, and only its own report closes it: mark nothing. If they want it left out, tell the Flock Assistant so; it reports that back.");
  if (p.item === "school_app" && job) return refuse("The Flock Assistant already reported how the school app went: mark nothing. Call status.");
  if (p.item === "school_result" && (!job || job.state === "running" || p.skipped)) return refuse("No report from the Flock Assistant on the school app yet: there is nothing to tell them. Call status.");
  if (p.item === "school_wait" && (!job || job.state !== "running" || p.skipped)) return refuse("The school app is not waiting on the Flock Assistant: call status.");
  writeState(cal, {
    ...s,
    // A hand-off (school_app, not skipped) starts the job; it is never the school app's result (owner 2026-12-18).
    ...(p.item === "school_app" && !p.skipped ? { school_job: { state: "running" as const, at: cal.now().getTime() } } : {}),
    ...(Array.isArray(p.via) && !p.skipped ? { activities_via: [...new Set((p.via as string[]).map((c) => c.toLowerCase() as Channel))] } : {}),
    ...(said(p.words) ? { activities_words: p.words.trim() } : {}),
    answered: { ...s.answered, [p.item]: p.skipped ? "skipped" : "answered" },
  });
  return { ok: true };
}

/**
 * school_portal_result { result, proof?, routine_id?, why? }: the setup's hand-back (agentInterface.setup.handBack), how the
 * school app job handed to the Flock Assistant ended, reported by the Flock Assistant itself as the end of that job (owner
 * 2026-12-18: "it should mark it success only when it is able to use the portal"; "Flock assistant should do this right and
 * not Flock"). Only the Flock Assistant's call is taken (`byAgent`: Flock's x-flock-agent-id, from the proven caller); the
 * Butler's is refused. connected needs `proof` (one item its reader read from the site) and the routine's id; failed needs
 * `why`. The latest report stands; a changed one is told again. Flock wakes the setup's chat after it, so the person is told.
 */
export function schoolPortalResult(cal: Cal, p: Record<string, unknown>, byAgent: string | null): { ok: true; result: SchoolResult } | OpError {
  if (byAgent !== FLOCK_ASSISTANT_ID) return refuse("Only the Flock Assistant reports how the school app job ended, at the end of that job. Mark nothing; call status.");
  if (typeof p.result !== "string" || !(SCHOOL_RESULTS as readonly string[]).includes(p.result)) return refuse(`result must be one of ${SCHOOL_RESULTS.join(", ")}.`);
  for (const f of ["proof", "routine_id", "why"] as const) if (p[f] !== undefined && p[f] !== null && !said(p[f])) return refuse(`${f} must be text.`);
  const result = p.result as SchoolResult;
  if (result === "connected" && (!said(p.proof) || !said(p.routine_id)))
    return refuse("connected needs proof (one item the reader itself read from the school app: its title and date) and routine_id. Not read for real yet: it is not connected; report failed with why, or finish the job first.");
  if (result === "failed" && !said(p.why)) return refuse("failed needs why.");
  const s = readState(cal);
  const job = jobOf(s);
  if (!job) return refuse("Family Calendar handed no school app job over: there is nothing to report.");
  const changed = job.state !== result;
  writeState(cal, {
    ...s,
    school_job: { state: result, at: cal.now().getTime(), ...(said(p.proof) ? { proof: p.proof.trim() } : {}), ...(said(p.routine_id) ? { routine_id: p.routine_id.trim() } : {}), ...(said(p.why) ? { why: p.why.trim() } : {}) },
    answered: { ...s.answered, ...(changed ? { school_result: undefined } : {}) },
  });
  return { ok: true, result };
}
