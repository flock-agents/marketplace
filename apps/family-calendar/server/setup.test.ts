// The calendar's setup, as the person picks "Reminders for the kids' school and activities" in the Butler's opening (owner
// 2026-11-30, round 2): how the school sends updates (no SMS), a school app handed to the Flock Assistant's plan, which
// writes the skill that reads it (its sign-in link is the one link), then classes and activities outside school, weekly with
// a reminder. One question at a time; the kids' names and ages from the sign-up page are never asked again. The plan builds
// the portal-reading skill and routine on the calendar's own agent (Butler), and that routine puts homework and circulars on
// the calendar with import_events, under one source and the portal's own refs, so a re-read updates.
import { describe, it, expect } from "bun:test";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { boot } from "./testkit";
import {
  ACTIVITIES_NEED, ACTIVITIES_UPDATES_NEED, ADDRESS_NEED, CHECK_TIME_NEED, EMAIL_NEED, EMAIL_ONLY_PROMISE, EMAIL_PROMISE, GMAIL_NEED, hasChild, HOW_NEED,
  JOINER_WHATSAPP_NEED, JOINER_WHATSAPP_PROMISE, schoolResultFacts, waitingFacts, whatsappNeed,
} from "./setup";

const ROOT = join(import.meta.dir, "..");
const manifest = JSON.parse(readFileSync(join(ROOT, "flock.app.json"), "utf8"));
const opNames: string[] = manifest.agentInterface.operations.map((o: { name: string }) => o.name);
const desc = (name: string) => manifest.agentInterface.operations.find((o: { name: string }) => o.name === name).description as string;

// What the setup hands the Butler: needs and facts, never a ready message (owner 2026-12-21).
const HOW = HOW_NEED, EMAIL = EMAIL_PROMISE, EMAIL_ONLY = EMAIL_ONLY_PROMISE, ADDRESS = ADDRESS_NEED, CHECK_TIME = CHECK_TIME_NEED;
const ACTIVITIES = ACTIVITIES_NEED, ACTIVITIES_UPDATES = ACTIVITIES_UPDATES_NEED, GMAIL = GMAIL_NEED;
const CONNECT_WHATSAPP = "whether to connect their WhatsApp now";
const promised = (text: string) => `Say this promise with it, word for word: "${text}" The rest of the question is yours to word.`;
/** The Flock Assistant's own report, as Flock relays it (x-flock-agent-id: flock-helper); owner 2026-12-18. */
const FA = { agentId: "flock-helper" };
const CONNECTED = { result: "connected", proof: "Sports day, Fri 12 Jan", routine_id: "r-school" };
/** The school app job ended connected, and the Butler told them: the setup goes on from there. */
async function reportedAndTold(k: { op: (n: string, p?: object, c?: object) => Promise<any> }) {
  expect((await k.op("school_portal_result", CONNECTED, FA)).ok).toBe(true);
  expect((await k.op("setup_answered", { item: "school_result" })).ok).toBe(true);
}
const KIDS = { "household.people": [{ name: "Agastya", relation: "kid", group: "child", age: 8 }, { name: "Mira", relation: "kid", group: "child", age: 5 }, { name: "spouse", relation: "spouse", group: "adult" }] };
/** A home with kids, as the school's questions need since 4.4.1-beta.4 (owner 2026-12-19: only a home with a child). */
async function bootKids() { const k = await boot(); k.tasks.setHousehold(KIDS); return k; }

describe("the setup in the manifest", () => {
  it("offers \"Reminders for the kids' school and activities\", second", () => {
    expect(manifest.agentInterface.offer).toEqual({ label: "Reminders for the kids' school and activities", order: 2,
      tip: "Btw, connect your email and I'll keep adding school dates and family updates to the Family Calendar. You can switch it off any time. Want that?", when: "kids",
      // Owner 2026-12-19: a home with no child is offered the email connect only, in these words.
      labelNoKids: "Reminders and important updates from your email",
      tipNoKids: "Btw, connect your email and I'll keep adding family updates to the Family Calendar. You can switch it off any time. Want that?" });
  });

  it("declares a setup: status, the calendar-setup skill, and its tools, each an operation the app declares", () => {
    const setup = manifest.agentInterface.setup;
    expect(setup).toEqual({ status: "status", skill: "calendar-setup", handBack: "school_portal_result", tools: ["status", "school_updates", "setup_answered", "add_events", "get_events"], joiner: { tools: ["status", "setup_answered"] } });
    for (const op of [setup.status, setup.handBack, ...setup.tools, ...setup.joiner.tools]) expect(opNames, op).toContain(op);
    // The hand-back is the Flock Assistant's, never a setup tool of the Butler's (owner 2026-12-18).
    expect(setup.tools).not.toContain("school_portal_result");
  });

  it("publishes the skill with setup: true and ships its instructions", () => {
    expect(manifest.publishedSkills.find((s: { id: string }) => s.id === "calendar-setup")).toMatchObject({ id: "calendar-setup", setup: true });
    expect(existsSync(join(ROOT, "skills", "calendar-setup", "instructions.md"))).toBe(true);
  });

  it("the skill says what to find out, with no ready message, no SMS, leaves the questions to status, never asks the kids' names or ages", () => {
    const skill = readFileSync(join(ROOT, "skills", "calendar-setup", "instructions.md"), "utf8");
    const text = skill.replace(/\s+/g, " ");
    for (const t of ["The words are yours", "When the focus gives a promise, say that one exactly as it stands; when it gives none, promise nothing.",
      "`status` gives each question in its turn", "Flock Assistant's job once handed on"]) expect(text, t).toContain(t);
    // The questions are written once, in status: the skill repeats none.
    expect(text).not.toMatch(/Shall I|web address|you suggest|outside school:|word for word/);
    expect(skill).toContain("Never ask the kids' names or ages");
    // A later change of time is the routine's schedule, changed the existing way.
    expect(skill).toContain("PUT /api/internal/crons/<id>");
    // Owner round 9: a dry run is Butler running the reader itself; never "being updated" without an open plan step.
    expect(skill).toContain("run_skill");
    expect(skill).toContain("never a delegation");
    expect(skill).toContain("Never say the reader \"is being updated\" unless a plan step that changes it is open");
    expect(skill).not.toMatch(/\bSMS\b|\bsms\b/);
    expect(skill).not.toContain("—");
  });

  it("import_events says the family's reading routines call it too: a school app's and the WhatsApp groups'", () => {
    expect(desc("import_events")).toContain("school-app:");
    expect(desc("import_events")).toContain("whatsapp:");
    expect(desc("import_events")).toContain("a correction keeps the earlier item's ref");
    expect(desc("import_events")).not.toContain("you never call it");
  });
});

// 4.4.1-beta.4 (owner 2026-12-19): the school and classes questions only in a home with a child; else the email only.
describe("only a home with a child is asked the school and classes (owner 2026-12-19)", () => {
  const schoolQs = [HOW, ADDRESS, CHECK_TIME, ACTIVITIES, ACTIVITIES_UPDATES, CONNECT_WHATSAPP, GMAIL, EMAIL];
  const noSchool = (focus: string) => { for (const q of schoolQs) expect(focus, q).not.toContain(q); };
  const ADULTS = { "household.people": [{ name: "Ravi", relation: "spouse", group: "adult" }] };

  it("hasChild: household.children, a child group, a kid relation or under 18; none, adults only or no facts: no child", () => {
    expect(hasChild(KIDS)).toBe(true);
    expect(hasChild({ "household.children": ["Mira"] })).toBe(true);
    expect(hasChild({ "household.people": [{ name: "Mira", relation: "daughter" }] })).toBe(true);
    expect(hasChild({ "household.people": [{ name: "Mira", age: 9 }] })).toBe(true);
    expect(hasChild(ADULTS)).toBe(false);
    expect(hasChild({ "household.people": [], "household.children": [] })).toBe(false);
    expect(hasChild(null)).toBe(false);
  });

  for (const [what, household] of [["adults only", ADULTS], ["lives alone", { "household.people": [] }], ["nothing known", null]] as const) {
    it(`${what}: the email only, with what a yes means, then done after a yes`, async () => {
      const k = await boot();
      k.tasks.setHousehold(household as Record<string, unknown> | null);
      let s = await k.op("status", {});
      expect(s.done).toBe(false);
      expect(s.focus).toContain(`${EMAIL_NEED}\n${promised(EMAIL_ONLY)}`);
      expect(s.focus).toContain("connect_email {}");
      noSchool(s.focus);
      expect((await k.op("setup_answered", { item: "email" })).ok).toBe(true);
      s = await k.op("status", {});
      expect(s.done).toBe(true);
      noSchool(s.focus);
    });
  }

  it("no child: a no to the email also finishes the setup, with nothing asked about school or classes", async () => {
    const k = await boot();
    k.tasks.setHousehold(ADULTS);
    expect((await k.op("setup_answered", { item: "email", skipped: true })).ok).toBe(true);
    const s = await k.op("status", {});
    expect(s.done).toBe(true);
    noSchool(s.focus);
  });

  it("a child at home: the email, then how the school sends updates, then the classes", async () => {
    const k = await boot();
    k.tasks.setHousehold({ "household.people": [{ name: "Ravi", relation: "spouse" }, { name: "Mira", relation: "daughter", age: 6 }] });
    let s = await k.op("status", {});
    expect(s.focus).toContain(EMAIL);
    expect(s.focus).not.toContain(EMAIL_ONLY);
    await k.op("setup_answered", { item: "email", skipped: true });
    s = await k.op("status", {});
    expect(s.done).toBe(false);
    expect(s.focus).toContain(HOW);
    await k.op("school_updates", { channels: ["email"], words: "email" });
    s = await k.op("status", {});
    expect(s.focus).toContain(ACTIVITIES);
  });

  it("no child, but they bring up a school while the setup is open: once saved, the school's questions carry on", async () => {
    const k = await boot();
    k.tasks.setHousehold(ADULTS);
    await k.op("setup_answered", { item: "email" });
    expect((await k.op("school_updates", { channels: ["whatsapp"], whatsapp_for: "school", words: "the school has a WhatsApp group" })).ok).toBe(true);
    const s = await k.op("status", {});
    expect(s.done).toBe(false);
    expect(s.focus).toContain(whatsappNeed("school"));
  });

  it("a joiner in a home with no child: their email only, then done; never the school and class groups", async () => {
    const J_WA = JOINER_WHATSAPP_NEED;
    const k = await boot();
    k.tasks.setHousehold(ADULTS);
    const as = { personId: "p-priya", setupRole: "joiner", privateSetup: null };
    let s = await k.op("status", { person: "Priya" }, as);
    expect(s.done).toBe(false);
    expect(s.focus).not.toContain(J_WA);
    await k.op("setup_answered", { item: "email" }, as);
    s = await k.op("status", { person: "Priya" }, as);
    expect(s.done).toBe(true);
    expect(s.focus).not.toContain(J_WA);
  });
});

describe("email first (owner 2026-12-06)", () => {
  it("the first question offers their email, with its promise word for word: only family updates go to the group", async () => {
    const k = await bootKids();
    k.tasks.setHousehold(KIDS);
    const s = await k.op("status", { person: "Shiva" });
    expect(s.done).toBe(false);
    expect(s.focus).toContain(`${EMAIL_NEED}\n${promised(EMAIL)}`);
    expect(s.focus).toContain("Agastya (8)");
    for (const t of ["setup_answered { item: \"email\" }, then connect_email {}", "their Personal Assistant sends them the sign-in privately",
      "Flock's line that they connected their email", "connected already: tell them so if they would want to know, then call status",
      "setup_answered { item: \"email\", skipped: true }", "they can ask you to connect their email whenever they like"]) expect(s.focus, t).toContain(t);
    expect(s.focus).not.toContain(HOW);
    expect(s.focus).not.toContain(GMAIL);
    expect(s.focus).not.toContain(ACTIVITIES);
  });

  it("a yes or a no to email: the school's question comes next, with no email in it", async () => {
    for (const skipped of [false, true]) {
      const k = await bootKids();
      expect((await k.op("setup_answered", { item: "email", ...(skipped ? { skipped } : {}) })).ok).toBe(true);
      const s = await k.op("status", {});
      expect(s.focus).toContain(HOW);
      expect(s.focus).not.toContain(EMAIL);
      expect(s.focus).toContain("nothing more is asked about it");
    }
  });

  it("email named for the school after the email step: Gmail is never asked again, at school or activities", async () => {
    for (const skipped of [false, true]) {
      const k = await bootKids();
      await k.op("setup_answered", { item: "email", ...(skipped ? { skipped } : {}) });
      await k.op("school_updates", { channels: ["app", "email"], app_url: "https://tcis.myclassboard.com", check_time: "16:00" });
      await k.op("setup_answered", { item: "school_app" });
      await reportedAndTold(k);
      const a = await k.op("status", {});
      expect(a.focus).toContain(ACTIVITIES);
      expect(a.focus).not.toContain(GMAIL);
      await k.op("setup_answered", { item: "activities" });
      const u = await k.op("status", {});
      expect(u.focus).toContain(ACTIVITIES_UPDATES);
      expect(u.focus).not.toContain(GMAIL);
      expect(u.focus).not.toContain("connect_email");
      expect(u.focus).toContain(skipped ? "they left it earlier, so ask nothing" : "their email is connected already; connect nothing");
      await k.op("setup_answered", { item: "activities_updates", via: ["email"], words: "the music class emails" });
      expect((await k.op("status", {})).done).toBe(true);
    }
  });
});

describe("status: one question at a time", () => {
  it("after the email step asks how the school sends updates (no SMS), with the kids from the sign-up page", async () => {
    const k = await bootKids();
    k.tasks.setHousehold(KIDS);
    await k.op("setup_answered", { item: "email", skipped: true });
    const s = await k.op("status", { person: "Shiva" });
    expect(s.done).toBe(false);
    expect(s.focus).toContain(HOW);
    expect(s.focus).toContain("Agastya (8)");
    expect(s.focus).toContain("Mira (5)");
    expect(s.focus).not.toContain("spouse");
    expect(s.focus).toContain("never ask their names or ages");
    expect(s.focus).not.toContain(ACTIVITIES);
    expect(s.focus).not.toMatch(/\bsms\b|\bSMS\b/);
  });

  it("with no household facts (an older Flock) no child is known: the email only, nothing about kids it does not know", async () => {
    const k = await boot();
    const s = await k.op("status", {});
    expect(s.focus).toContain(EMAIL_ONLY);
    expect(s.focus).not.toContain(EMAIL);
    expect(s.focus).not.toContain("Kids at home");
  });

  it("a school app named: the next step hands it to flock-helper with a brief to write the skill, the kids and the app in it", async () => {
    const k = await bootKids();
    k.tasks.setHousehold(KIDS);
    const r = await k.op("school_updates", { channels: ["app"], app: "MyClassBoard", app_url: "https://tcis.myclassboard.com", words: "They use MyClassBoard" });
    expect(r.ok).toBe(true);
    expect(r.say).toBeUndefined();
    // First, once: what time the daily check runs.
    const ask = await k.op("status", {});
    expect(ask.focus).toContain(CHECK_TIME);
    expect(ask.focus).not.toContain("flock-helper");
    expect((await k.op("school_updates", { check_time: "16:00" })).ok).toBe(true);
    const s = await k.op("status", {});
    expect(s.done).toBe(false);
    // Owner 2026-12-18: the job ends with the Flock Assistant's own report to the app, success only after one real read.
    for (const w of ["it ends with your report to Family Calendar, before your final reply", `POST /api/apps/${k.cal.appId}/ops/school_portal_result`,
      "\"result\": \"connected\"", "ONLY once the reader is live and has read MyClassBoard for real once", "\"result\": \"failed\"", "\"result\": \"dropped\"",
      "the first run is started for the family (start none yourself)"]) expect(s.focus, w).toContain(w);
    expect(s.focus).not.toContain("run it once now");
    expect(s.focus).not.toContain(CHECK_TIME);
    expect(s.focus).toContain("delegate");
    expect(s.focus).toContain("flock-helper");
    // The brief: the school job's goal, the site, the kids, a skill and a routine on the agent sending it, writing through
    // the calendar's import_events under one source and the portal's own refs.
    for (const w of ["Keeps track of school circulars, fees, homework and events and puts the dates in the Family Calendar", "MyClassBoard",
      "https://tcis.myclassboard.com", "Agastya (8)", "Mira (5)", "login", "routine", "on me", "import_events", "\"source\": \"school-app:myclassboard\"",
      "ref", "homework", "kind \"deadline\"", "todos", "circular", "notes", "re-read", "keeps that earlier item's ref",
      // One routine a day at the time they chose, and its one summary in the family group (else the person's chat).
      "ONE routine", "every day at 4 pm", "\"0 16 * * *\"", "family's time zone", "family group", "my chat with them",
      "what is new from school", "the agent decides what in it is worth telling them and how", "Names, dates, times and amounts are never changed", "homework with the day each is due", "NOTHING_NEW",
      // Owner round 5: what is due or happens tomorrow goes first.
      "what is due or happening tomorrow",
      // Owner round 8: attachments are always read, never left as file names.
      "Attachments are read every time", "take the attachment link's href", "fetch it with the saved sign-in", "never a click-download",
      "opens files in its viewer", "missing (404) is skipped and noted", "pdftotext",
      // Owner round 9: the plan proves it on one file, writes it into the reader, and never reads or relays the files itself.
      "Prove the file step on ONE attachment, write it into the reader's instructions, and stop there", "never reads the family's files or relays what they say itself", ".pptx or .docx by unzipping it",
      "an image by looking at it", "from what the file says, not only its title", "never has to ask", "keeps the item's ref",
      "what the files said (today's diary, the dates in a monthly log)"]) expect(s.focus, w).toContain(w);
    expect(s.focus).not.toContain("twice a day");
    expect(s.focus).not.toContain("never messages the family");
    expect(s.focus).toContain("setup_answered { item: \"school_app\" }");
    expect(s.focus).not.toContain("action sign_in");
    expect(s.focus).not.toContain(ACTIVITIES);
    // Handed on (owner 2026-12-18): the setup carries on with the activities at once; nothing waits on the sign-in.
    expect((await k.op("setup_answered", { item: "school_app" })).ok).toBe(true);
    const next = await k.op("status", {});
    expect(next.focus).toContain(ACTIVITIES);
    expect(next.focus).not.toContain("Waiting for their sign-in");
    expect(next.focus).toContain("MyClassBoard is with the Flock Assistant");
    expect(next.focus).toContain("never say it is, never mark it");
    expect(next.focus).not.toContain("delegate {");
  });

  it("a school app: never which one (owner, live run 7); the setup asks only its address, before the time, and names the app from it", async () => {
    const k = await bootKids();
    expect((await k.op("status", {})).focus).not.toContain("which one");
    expect((await k.op("school_updates", { channels: ["app"], words: "the school has an app" })).ok).toBe(true);
    const a = await k.op("status", {});
    expect(a.focus).toContain(ADDRESS);
    expect(a.focus).not.toContain("Which school app");
    expect(a.focus).toContain("school_updates { app_url");
    expect(a.focus).not.toContain(CHECK_TIME);
    expect(a.focus).not.toContain("flock-helper");
    await k.op("school_updates", { app_url: "https://tcis.myclassboard.com" });
    const t = await k.op("status", {});
    expect(t.focus).toContain(CHECK_TIME);
    expect(t.focus).not.toContain("web address");
    await k.op("school_updates", { check_time: "16:00" });
    const h = await k.op("status", {});
    expect(h.focus).toContain("flock-helper");
    expect(h.focus).toContain("https://tcis.myclassboard.com");
    expect(h.focus).not.toContain("address not known");
    expect(h.focus).toContain("ask the family nothing");
    // The name comes from the address: MyClassBoard for tcis.myclassboard.com, in the brief and its source.
    expect(h.focus).toContain("The school sends updates on MyClassBoard");
    expect(h.focus).toContain("\"source\": \"school-app:myclassboard\"");
  });

  it("the app's name from its address: a known one by its own name, else the address's host; a name they said stays", async () => {
    const { appNameFrom } = await import("./setup");
    expect(appNameFrom("https://tcis.myclassboard.com/login")).toBe("MyClassBoard");
    expect(appNameFrom("tcis.myclassboard.com")).toBe("MyClassBoard");
    expect(appNameFrom("https://www.entab.in/school")).toBe("Entab");
    expect(appNameFrom("https://portal.greenwood.edu.in")).toBe("portal.greenwood.edu.in");
    const k = await bootKids();
    await k.op("school_updates", { channels: ["app"], app: "Skool Diary", app_url: "https://parents.skooldiary.in" });
    await k.op("school_updates", { check_time: "16:00" });
    expect((await k.op("status", {})).focus).toContain("The school sends updates on Skool Diary");
  });

  it("an address with no scheme is kept with https://", async () => {
    const k = await bootKids();
    await k.op("school_updates", { channels: ["app"], app_url: "tcis.myclassboard.com" });
    await k.op("school_updates", { check_time: "16:00" });
    expect((await k.op("status", {})).focus).toContain("https://tcis.myclassboard.com");
  });

  it("the check time they give is the routine's; a time like 5:30 pm reads back plainly; a bad time is refused", async () => {
    const k = await bootKids();
    await k.op("school_updates", { channels: ["app"], app: "Entab", app_url: "https://entab.example.org" });
    const bad = await k.op("school_updates", { check_time: "5pm" });
    expect(bad).toMatchObject({ code: "APP_REFUSED", status: 400 });
    expect(bad.error).toContain("HH:MM");
    expect((await k.op("status", {})).focus).toContain(CHECK_TIME);
    await k.op("school_updates", { check_time: "17:30" });
    const s = await k.op("status", {});
    expect(s.focus).toContain("every day at 5:30 pm");
    expect(s.focus).toContain("\"30 17 * * *\"");
  });

  it("the time question says a plain ok or no time is 4 pm", async () => {
    const k = await bootKids();
    await k.op("school_updates", { channels: ["app"], app: "Entab", app_url: "https://entab.example.org" });
    expect((await k.op("status", {})).focus).toContain("check_time: \"16:00\"");
  });

  it("after the hand-off the setup carries on: the activities first while the job runs, then the school's WhatsApp; the sign-in is never the Butler's to mark", async () => {
    const k = await bootKids();
    await k.op("school_updates", { channels: ["app", "whatsapp"], app_url: "https://tcis.myclassboard.com", check_time: "16:00" });
    const hand = await k.op("status", {});
    expect(hand.focus).toContain("flock-helper");
    expect(hand.focus).toContain("it records the hand-off only");
    expect(hand.focus).toContain("then call status and ask its next question in the same message");
    await k.op("setup_answered", { item: "school_app" });
    const w = await k.op("status", {});
    expect(w.done).toBe(false);
    expect(w.focus).toContain(ACTIVITIES);
    expect(w.focus).not.toContain("whether to connect");
    expect(w.focus).not.toContain("school_sign_in");
    const signedIn = await k.op("setup_answered", { item: "school_sign_in" });
    expect(signedIn.code).toBe("APP_REFUSED");
    expect(signedIn.error).toContain("part of the Flock Assistant's job");
    await k.op("setup_answered", { item: "activities", skipped: true });
    // The school's own groups come once the activities are asked.
    expect((await k.op("status", {})).focus).toContain(CONNECT_WHATSAPP);
  });

  it("no wait when the school app was skipped", async () => {
    const k = await bootKids();
    await k.op("school_updates", { channels: ["app"], app_url: "https://tcis.myclassboard.com" });
    await k.op("setup_answered", { item: "school_app", skipped: true });
    expect((await k.op("status", {})).focus).toContain(ACTIVITIES);
  });

  it("a school app they would rather leave is skipped, and the setup goes on", async () => {
    const k = await bootKids();
    await k.op("school_updates", { channels: ["app"], app: "Entab", app_url: "https://entab.example.org" });
    await k.op("setup_answered", { item: "school_app", skipped: true });
    expect((await k.op("status", {})).focus).toContain(ACTIVITIES);
  });

  it("no passive line on save: school_updates says nothing about WhatsApp or Gmail (owner live run 6)", async () => {
    const k = await bootKids();
    const r = await k.op("school_updates", { channels: ["whatsapp", "email"], whatsapp_for: "activities", words: "whatsapp is for activities, emails too" });
    expect(r.ok).toBe(true);
    expect(r.say).toBeUndefined();
  });

  it("school app + WhatsApp for the activities: the app's sign-in, then activities, then WhatsApp for the activity groups (never asked how)", async () => {
    const k = await bootKids();
    await k.op("school_updates", { channels: ["whatsapp", "app"], app_url: "https://tcis.myclassboard.com", whatsapp_for: "activities", words: "whatsapp is for activities. app for school stuff" });
    await k.op("school_updates", { check_time: "16:00" });
    expect((await k.op("status", {})).focus).toContain("flock-helper");
    await k.op("setup_answered", { item: "school_app" });
    const act = await k.op("status", {});
    expect(act.focus).toContain(ACTIVITIES);
    expect(act.focus).toContain("Then call status and ask its next question in the same message");
    expect(act.focus).not.toContain("whether to connect");
    await k.op("setup_answered", { item: "activities" });
    const w = await k.op("status", {});
    expect(w.focus).toContain(whatsappNeed("activities"));
    expect(w.focus).toContain("setup_answered { item: \"whatsapp\" }, then whatsapp_groups { action: \"connect\" }");
    expect(w.focus).not.toContain(ACTIVITIES_UPDATES);
    await k.op("setup_answered", { item: "whatsapp" });
    // Waits for the chat-picking with their Personal Assistant: never done, nothing new, while it is open.
    const wait = await k.op("status", {});
    expect(wait.done).toBe(false);
    for (const t of ["Waiting for their WhatsApp", "send nothing else new", "never say the calendar is set up yet", "setup_answered { item: \"whatsapp_shared\" }",
      "setup_answered { item: \"whatsapp_shared\", skipped: true }",
      // Owner 2026-12-01: the first read runs as soon as the chats are shared, started by the agent from the interview.
      "the one named \"Read the family's WhatsApp groups\", then POST /api/routines/<its id>/run"]) expect(wait.focus, t).toContain(t);
    expect(wait.focus).toContain("MyClassBoard is with the Flock Assistant");
    await k.op("setup_answered", { item: "whatsapp_shared" });
    // They already said the groups are for the activities: how the classes send updates is not asked. The school app job
    // has no report yet: never "all set" (owner 2026-12-18).
    const closing = await k.op("status", {});
    expect(closing.done).toBe(false);
    expect(closing.focus).toContain(waitingFacts("MyClassBoard"));
    await k.op("setup_answered", { item: "school_wait" });
    await reportedAndTold(k);
    expect((await k.op("status", {})).done).toBe(true);
  });

  it("the school on WhatsApp: WhatsApp is connected, and its chats shared, before the activities", async () => {
    const k = await bootKids();
    await k.op("school_updates", { channels: ["whatsapp"], whatsapp_for: "school", words: "class whatsapp group" });
    const w = await k.op("status", {});
    expect(w.focus).toContain("so you can read the school groups.");
    expect(w.focus).not.toContain(ACTIVITIES);
    await k.op("setup_answered", { item: "whatsapp" });
    const wait = await k.op("status", {});
    expect(wait.focus).toContain("Waiting for their WhatsApp");
    expect(wait.focus).not.toContain(ACTIVITIES);
    await k.op("setup_answered", { item: "whatsapp_shared" });
    expect((await k.op("status", {})).focus).toContain(ACTIVITIES);
  });

  it("a Home from before 3.6.2 (email never offered) where the school emails: Gmail is asked before the activities, after the school app's job", async () => {
    const k = await bootKids();
    await k.op("school_updates", { channels: ["app", "email"], app_url: "https://tcis.myclassboard.com", check_time: "16:00" });
    await k.op("setup_answered", { item: "school_app" });
    expect((await k.op("status", {})).focus).not.toContain(GMAIL);
    await reportedAndTold(k);
    const e = await k.op("status", {});
    expect(e.focus).toContain(GMAIL);
    expect(e.focus).toContain("setup_answered { item: \"email\" }, then connect_email {}");
    expect(e.focus).not.toContain(ACTIVITIES);
    await k.op("setup_answered", { item: "email" });
    expect((await k.op("status", {})).focus).toContain(ACTIVITIES);
  });

  it("a Home from before 3.6.2: the school's login goes app sign-in, then WhatsApp, then Gmail, one at a time", async () => {
    const k = await bootKids();
    await k.op("school_updates", { channels: ["app", "whatsapp", "email"], whatsapp_for: "both", app_url: "https://tcis.myclassboard.com", check_time: "16:00" });
    await k.op("setup_answered", { item: "school_app" });
    await reportedAndTold(k);
    expect((await k.op("status", {})).focus).toContain("so you can read the school and activity groups.");
    await k.op("setup_answered", { item: "whatsapp" });
    expect((await k.op("status", {})).focus).not.toContain(GMAIL);
    await k.op("setup_answered", { item: "whatsapp_shared" });
    expect((await k.op("status", {})).focus).toContain(GMAIL);
    await k.op("setup_answered", { item: "email", skipped: true });
    await k.op("add_events", { events: [{ title: "Swimming", who: "Agastya", weekdays: ["Tue"], start_time: "17:00", reminder: 60 }] });
    await k.op("setup_answered", { item: "activities" });
    // WhatsApp covers both, and it is connected already: nothing more to ask.
    expect((await k.op("status", {})).done).toBe(true);
  });

  it("activities on WhatsApp when WhatsApp was connected for the school: no second connect, told how to share those groups too", async () => {
    const k = await bootKids();
    await k.op("school_updates", { channels: ["whatsapp"], whatsapp_for: "school" });
    await k.op("setup_answered", { item: "whatsapp" });
    await k.op("setup_answered", { item: "whatsapp_shared" });
    await k.op("setup_answered", { item: "activities" });
    const q = await k.op("status", {});
    expect(q.focus).toContain(ACTIVITIES_UPDATES);
    expect(q.focus).toContain("setup_answered { item: \"activities_updates\", via: [whatsapp | app | email], words: their reply }");
    expect(q.focus).toContain("connect nothing. To share the activity groups too, they tell their Personal Assistant which ones");
    expect(q.focus).not.toContain("whatsapp_groups { action: \"connect\" }");
    expect((await k.op("setup_answered", { item: "activities_updates", via: ["whatsapp"], words: "the swim class has a group" })).ok).toBe(true);
    expect((await k.op("status", {})).done).toBe(true);
  });

  it("activities on WhatsApp or email not yet asked (a Home from before 3.6.2): that connect comes after the activities; an app is only kept", async () => {
    const k = await bootKids();
    await k.op("school_updates", { channels: ["app"], app_url: "https://tcis.myclassboard.com", check_time: "16:00" });
    await k.op("setup_answered", { item: "school_app", skipped: true });
    await k.op("setup_answered", { item: "activities" });
    const q = await k.op("status", {});
    expect(q.focus).toContain(ACTIVITIES_UPDATES);
    expect(q.focus).toContain("An app: their words are kept");
    await k.op("setup_answered", { item: "activities_updates", via: ["whatsapp", "email", "app"], words: "group for swimming, music emails, chess has an app" });
    expect((await k.op("status", {})).focus).toContain("so you can read the activity groups.");
    await k.op("setup_answered", { item: "whatsapp" });
    expect((await k.op("status", {})).focus).toContain("Waiting for their WhatsApp");
    await k.op("setup_answered", { item: "whatsapp_shared" });
    expect((await k.op("status", {})).focus).toContain(GMAIL);
    await k.op("setup_answered", { item: "email" });
    expect((await k.op("status", {})).done).toBe(true);
    // via and words are only for the activities' answer; a way that is not one is refused.
    expect(await k.op("setup_answered", { item: "email", via: ["email"] })).toMatchObject({ code: "APP_REFUSED", status: 400 });
    expect(await k.op("setup_answered", { item: "activities_updates", via: ["sms"] })).toMatchObject({ code: "APP_REFUSED", status: 400 });
  });

  it("no activities named: the activities' login is not asked", async () => {
    const k = await bootKids();
    await k.op("school_updates", { channels: ["app", "email"], app_url: "https://tcis.myclassboard.com", check_time: "16:00" });
    await k.op("setup_answered", { item: "school_app", skipped: true });
    await k.op("setup_answered", { item: "email", skipped: true });
    expect((await k.op("status", {})).focus).toContain("None at all, or they want to leave it: setup_answered { item: \"activities\", skipped: true }");
    await k.op("setup_answered", { item: "activities", skipped: true });
    const s = await k.op("status", {});
    expect(s.done).toBe(true);
    expect(s.focus).not.toContain(ACTIVITIES_UPDATES);
  });

  it("a Home part-way through on the old order (activities answered, WhatsApp not yet asked) still goes on", async () => {
    const k = await bootKids();
    await k.op("school_updates", { channels: ["whatsapp", "email"], whatsapp_for: "activities" });
    await k.op("setup_answered", { item: "activities" });
    // Gmail (the school's) first, then WhatsApp for the activity groups, never asked how the classes send updates.
    expect((await k.op("status", {})).focus).toContain(GMAIL);
    await k.op("setup_answered", { item: "email", skipped: true });
    expect((await k.op("status", {})).focus).toContain("so you can read the activity groups.");
    await k.op("setup_answered", { item: "whatsapp", skipped: true });
    expect((await k.op("status", {})).done).toBe(true);
  });

  it("the WhatsApp question follows what they said the groups are for, never assumed; a no skips the wait with a line for later", async () => {
    const ask = async (whatsapp_for?: string) => {
      const k = await bootKids();
      await k.op("school_updates", { channels: ["whatsapp"], ...(whatsapp_for ? { whatsapp_for } : {}) });
      await k.op("setup_answered", { item: "activities" });
      return k;
    };
    expect((await (await ask("school")).op("status", {})).focus).toContain("so you can read the school groups.");
    expect((await (await ask("both")).op("status", {})).focus).toContain("so you can read the school and activity groups.");
    const k = await ask();
    const w = await k.op("status", {});
    expect(w.focus).toContain("so you can read the groups they share with the family.");
    expect(w.focus).toContain("they can ask you to connect WhatsApp whenever they like");
    await k.op("setup_answered", { item: "whatsapp", skipped: true });
    // Activities named (the old order answered them first): how the classes send updates comes next; left, it is done.
    const after = await k.op("status", {});
    expect(after.focus).toContain(ACTIVITIES_UPDATES);
    expect(after.focus).toContain("they left it earlier, so ask nothing");
    await k.op("setup_answered", { item: "activities_updates", skipped: true });
    expect((await k.op("status", {})).done).toBe(true);
    expect(await (await bootKids()).op("school_updates", { channels: ["whatsapp"], whatsapp_for: "gym" })).toMatchObject({ code: "APP_REFUSED", status: 400 });
  });

  it("refuses SMS and any other way; a school app needs no name", async () => {
    const k = await bootKids();
    for (const c of ["sms", "fax"]) {
      const bad = await k.op("school_updates", { channels: [c] });
      expect(bad).toMatchObject({ code: "APP_REFUSED", status: 400 });
      expect(bad.error).toContain("whatsapp, app, email");
    }
    await k.op("setup_answered", { item: "email" });
    expect((await k.op("status", {})).focus).toContain(HOW);
    expect((await k.op("school_updates", { channels: ["app"] })).ok).toBe(true);
  });

  it("activities go on weekly with no reminder (the briefs name them); setup_answered closes the setup", async () => {
    const k = await boot({ now: () => new Date(2026, 10, 30, 10, 0) });
    k.tasks.setHousehold(KIDS);
    await k.op("school_updates", { channels: ["whatsapp"] });
    await k.op("setup_answered", { item: "whatsapp", skipped: true });
    const s = await k.op("status", {});
    for (const w of ["add_events", "weekdays", "no reminder"]) expect(s.focus, w).toContain(w);
    expect(s.focus).not.toContain("reminder: 60");
    const added = await k.op("add_events", { events: [{ title: "Swimming", who: "Agastya", weekdays: ["Tue"], start_time: "17:00" }] });
    expect(added.error).toBeUndefined();
    expect(k.rows("events").filter((e) => e.title === "Swimming").map((e) => [e.who, e.repeat, e.start_time, e.reminder_minutes])).toEqual([["Agastya", "weekly", "17:00", null]]);
    expect((await k.op("setup_answered", { item: "activities" })).ok).toBe(true);
    expect((await k.op("status", {})).focus).toContain(ACTIVITIES_UPDATES);
    await k.op("setup_answered", { item: "activities_updates", via: ["app"], words: "the swim school has an app" });
    const done = await k.op("status", {});
    expect(done.done).toBe(true);
    expect(done.focus).toContain("Nothing to ask");
  });

  it("skipping the first question goes straight to activities; none at all closes it", async () => {
    const k = await bootKids();
    await k.op("setup_answered", { item: "updates", skipped: true });
    expect((await k.op("status", {})).focus).toContain(ACTIVITIES);
    await k.op("setup_answered", { item: "activities", skipped: true });
    expect((await k.op("status", {})).done).toBe(true);
  });

  it("refuses an item that is not the setup's", async () => {
    const k = await bootKids();
    const r = await k.op("setup_answered", { item: "sign_in" });
    expect(r).toMatchObject({ code: "APP_REFUSED", status: 400 });
    expect(r.error).toContain("updates, school_app, whatsapp, whatsapp_shared, email, activities, activities_updates, school_wait, school_result");
  });
});

// Owner 2026-12-18: "It seems to be a normal job given to Flock assistant and it should mark it success only when it is able
// to use the portal"; "Flock assistant should do this right and not Flock." The Butler hands the school app over and marks
// nothing; the Flock Assistant's own report (school_portal_result, the setup's hand-back) is what ends it.
describe("the school app job, ended by the Flock Assistant's report", () => {
  const CLOSING = waitingFacts("MyClassBoard");
  /** A school app handed over, and every other question asked. */
  async function allAskedWhileRunning() {
    const k = await bootKids();
    await k.op("setup_answered", { item: "email", skipped: true });
    await k.op("school_updates", { channels: ["app"], app_url: "https://tcis.myclassboard.com", check_time: "16:00" });
    await k.op("setup_answered", { item: "school_app" });
    await k.op("setup_answered", { item: "activities", skipped: true });
    return k;
  }
  const PLAIN = /\b(reader|verification|verified|plan|build|built|step|card)\b/i;

  it("the Butler cannot mark it done: no sign-in to mark, no second hand-off, no report of its own, nothing to tell before a report", async () => {
    const k = await allAskedWhileRunning();
    for (const [op, p] of [["setup_answered", { item: "school_sign_in" }], ["setup_answered", { item: "school_app" }], ["setup_answered", { item: "school_app", skipped: true }],
      ["setup_answered", { item: "school_result" }], ["school_portal_result", CONNECTED]] as const) {
      const r = await k.op(op, p);
      expect(r.code, `${op} ${JSON.stringify(p)}`).toBe("APP_REFUSED");
    }
    expect((await k.op("school_portal_result", CONNECTED)).error).toContain("Only the Flock Assistant reports how the school app job ended");
    expect((await k.op("status", {})).done).toBe(false);
  });

  it("every question asked and the job still running: never all set; the closing names the school app once, then it waits", async () => {
    const k = await allAskedWhileRunning();
    const c = await k.op("status", {});
    expect(c.done).toBe(false);
    expect(c.waiting).toBeUndefined();
    expect(c.focus).toContain(`in your own words, with where it stands: ${CLOSING}`);
    expect(c.focus).toContain("setup_answered { item: \"school_wait\" }");
    expect(c.focus).not.toContain("Everything is asked. Nothing to ask.");
    expect((await k.op("setup_answered", { item: "school_wait" })).ok).toBe(true);
    const w = await k.op("status", {});
    expect(w).toMatchObject({ done: false, waiting: true });
    expect(w.focus).not.toContain(CLOSING);
    expect(w.focus).toContain("until the Flock Assistant reports back");
  });

  it("success only with the proof of one real read and the routine: then told once, its first run started, and the setup closes", async () => {
    const k = await allAskedWhileRunning();
    await k.op("setup_answered", { item: "school_wait" });
    for (const p of [{ result: "connected" }, { result: "connected", routine_id: "r-school" }, { result: "connected", proof: "Sports day" }, { result: "maybe" }]) {
      expect((await k.op("school_portal_result", p, FA)).code, JSON.stringify(p)).toBe("APP_REFUSED");
    }
    expect((await k.op("status", {})).waiting).toBe(true);
    expect(await k.op("school_portal_result", CONNECTED, FA)).toEqual({ ok: true, result: "connected" });
    const t = await k.op("status", {});
    expect(t.done).toBe(false);
    expect(t.waiting).toBeUndefined();
    expect(t.focus).toContain("in your own words: MyClassBoard is connected; it is read every day at 4 pm and anything new goes on the calendar.");
    expect(t.focus).toContain("POST /api/routines/r-school/run, once");
    expect((await k.op("setup_answered", { item: "school_result" })).ok).toBe(true);
    const done = await k.op("status", {});
    expect(done.done).toBe(true);
    expect(done.focus).not.toContain("MyClassBoard is connected");
  });

  it("could not be connected, or left out by the family: told plainly once, and the setup closes", async () => {
    for (const [report, line] of [
      [{ result: "failed", why: "The portal blocks automated sign-in" }, "MyClassBoard could not be connected, so its updates will not come to the calendar. The reason reported to you (put it plainly, or leave it out when it is only technical): The portal blocks automated sign-in"],
      [{ result: "dropped" }, "MyClassBoard is left out, as they asked, so its updates will not come to the calendar."],
    ] as const) {
      const k = await allAskedWhileRunning();
      await k.op("setup_answered", { item: "school_wait" });
      expect((await k.op("school_portal_result", report, FA)).ok).toBe(true);
      const t = await k.op("status", {});
      expect(t.focus).toContain(`in your own words: ${line}`);
      expect(t.focus).not.toContain("/run");
      await k.op("setup_answered", { item: "school_result" });
      expect((await k.op("status", {})).done).toBe(true);
    }
    expect((await (await bootKids()).op("school_portal_result", { result: "failed" }, FA)).code).toBe("APP_REFUSED");
  });

  it("a report that comes while questions remain is told first, then the setup goes on; never told twice", async () => {
    const k = await bootKids();
    await k.op("setup_answered", { item: "email", skipped: true });
    await k.op("school_updates", { channels: ["app"], app_url: "https://tcis.myclassboard.com", check_time: "17:30" });
    await k.op("setup_answered", { item: "school_app" });
    await k.op("school_portal_result", CONNECTED, FA);
    const t = await k.op("status", {});
    expect(t.focus).toContain("MyClassBoard is connected; it is read every day at 5:30 pm");
    expect(t.focus).toContain("call status and ask its next question in the same message");
    expect(t.focus).not.toContain(ACTIVITIES);
    await k.op("setup_answered", { item: "school_result" });
    const next = await k.op("status", {});
    expect(next.focus).toContain(ACTIVITIES);
    expect(next.focus).not.toContain("is connected");
    // The same report again changes nothing; a changed one is told again.
    await k.op("school_portal_result", CONNECTED, FA);
    expect((await k.op("status", {})).focus).toContain(ACTIVITIES);
    await k.op("school_portal_result", { result: "failed", why: "The school changed its sign-in" }, FA);
    expect((await k.op("status", {})).focus).toContain("MyClassBoard could not be connected");
  });

  it("a Home handed over before 4.4.1-beta.4 (school_app answered, no job kept) waits for the report the same way", async () => {
    const k = await bootKids();
    await k.op("setup_answered", { item: "email", skipped: true });
    await k.op("school_updates", { channels: ["app"], app_url: "https://tcis.myclassboard.com", check_time: "16:00" });
    await k.op("setup_answered", { item: "school_app" });
    k.cal.kit.sqlite.query("UPDATE fc_meta SET value = json_remove(value, '$.school_job') WHERE key = 'setup'").run();
    await k.op("setup_answered", { item: "activities", skipped: true });
    expect((await k.op("status", {})).focus).toContain(CLOSING);
    expect((await k.op("school_portal_result", { result: "dropped" }, FA)).ok).toBe(true);
  });

  it("only the email's promise is said word for word (owner 2026-12-21): no other step hands over a message or implies a promise, the household's WhatsApp included", async () => {
    const k = await bootKids();
    const seen: string[] = [];
    const step = async (op: string, p: object, call?: object) => { seen.push((await k.op("status", {})).focus); expect((await k.op(op, p, call)).ok).toBe(true); };
    await step("setup_answered", { item: "email", skipped: true });
    await step("school_updates", { channels: ["app", "whatsapp"], whatsapp_for: "school", app_url: "https://tcis.myclassboard.com" });
    await step("school_updates", { check_time: "16:00" });
    const handOff = (await k.op("status", {})).focus as string;
    expect(handOff.match(/word for word/g)).toHaveLength(1);
    await k.op("setup_answered", { item: "school_app" });
    await step("setup_answered", { item: "activities" });
    await step("setup_answered", { item: "activities_updates", via: ["app"] });
    await step("setup_answered", { item: "whatsapp", skipped: true });
    await step("setup_answered", { item: "school_wait" });
    await k.op("school_portal_result", CONNECTED, FA);
    await step("setup_answered", { item: "school_result" });
    const [email, ...rest] = seen;
    expect(email.replace(promised(EMAIL), "")).not.toMatch(/word for word|as it is|in one line/);
    expect(rest.some((focus) => focus.includes("whether to connect their WhatsApp now"))).toBe(true);
    for (const focus of rest) expect(focus).not.toMatch(/word for word|promise with it|must know|as it is|in one line/);
  });

  it("the promises are the sentences the family has always been given, unchanged", () => {
    expect(EMAIL).toBe("I'll only send family updates to the group: school, classes, trips and family plans. Nothing else from your mail is shared.");
    expect(EMAIL_ONLY).toBe("I'll pull reminders and important updates from it into the family calendar. Nothing else from your mail is shared.");
    expect(JOINER_WHATSAPP_PROMISE).toBe("Only family updates from them come to the group, never the rest of your chats. Your Personal Assistant connects them with you privately.");
  });

  it("the facts for the person are plain: no reader, verification, plan, build, step or card", () => {
    for (const line of [CLOSING, ...(["connected", "failed", "dropped"] as const).map((state) => schoolResultFacts("MyClassBoard", { state }))]) {
      expect(line).not.toMatch(PLAIN);
    }
  });
});

describe("the routine's writes, as the brief asks for them", () => {
  it("taken by import_events: a homework deadline with its to-do and a circular, and a re-read updates", async () => {
    const k = await boot({ now: () => new Date(2026, 11, 1, 7, 10) });
    const homework = { ref: "hw-881", kind: "deadline", title: "Agastya's maths homework", date: "2026-12-03", who: "Agastya", notes: "Page 42, sums 1 to 10", todos: [{ title: "Agastya's maths homework, page 42", due: "2026-12-03" }] };
    const items = [
      homework,
      { ref: "circ-77", kind: "event", title: "Annual day", date: "2026-12-12", start_time: "09:00", who: "Agastya", notes: "Wear the white uniform" },
    ];
    const r = await k.op("import_events", { source: "school-app:myclassboard", label: "MyClassBoard", items });
    expect(r.results.map((x: any) => x.result)).toEqual(["added", "added"]);
    const again = await k.op("import_events", { source: "school-app:myclassboard", label: "MyClassBoard", items: [{ ...homework, date: "2026-12-04", todos: [{ ...homework.todos[0], due: "2026-12-04" }] }] });
    expect(again.results[0].result).toBe("moved");
    expect(k.rows("events").filter((e) => e.title === "Agastya's maths homework").map((e) => [e.kind, e.date])).toEqual([["deadline", "2026-12-04"]]);
  });

  it("a WhatsApp group's message and its correction: the later message keeps the first's ref, so the event moves, then is called off", async () => {
    const k = await boot({ now: () => new Date(2026, 11, 1, 9, 0) });
    const src = { source: "whatsapp:TCIS Grade 2B Parents", label: "TCIS Grade 2B Parents" };
    const ptm = { ref: "2026-12-01T08:15:00Z|Ms Rao", kind: "event", title: "Parent-teacher meeting", date: "2026-12-05", start_time: "10:00", who: "Agastya", notes: "Bring the report card" };
    expect((await k.op("import_events", { ...src, items: [ptm] })).results[0].result).toBe("added");
    expect((await k.op("import_events", { ...src, items: [{ ...ptm, date: "2026-12-06" }] })).results[0].result).toBe("moved");
    expect((await k.op("import_events", { ...src, items: [{ ...ptm, date: "2026-12-06", cancelled: true }] })).results[0].result).toBe("cancelled");
    expect(k.rows("events").filter((e) => e.title === "Parent-teacher meeting").map((e) => [e.date, e.status])).toEqual([["2026-12-06", "cancelled"]]);
  });
});

describe("usable and share_with in the status", () => {
  it("usable only once an event is saved; the calendar names no one to share with", async () => {
    const k = await bootKids();
    const empty = await k.op("status", {});
    expect(empty.usable).toBe(false);
    expect(empty.share_with).toEqual([]);
    await k.op("add_events", { events: [{ title: "Swimming", who: "Agastya", weekdays: ["Tue"], start_time: "17:00", reminder: 60 }] });
    const after = await k.op("status", {});
    expect(after.usable).toBe(true);
    expect(after.share_with).toEqual([]);
  });

  it("declares why to share it", () => {
    expect(manifest.family).toMatchObject({ shareReason: "so you both get reminders from the family calendar" });
  });
});

// 4.3.0 (owner 2026-12-10): a second person (joiner) in the family group is asked their own setup, from Flock's headers
// (the SDK's ctx: personId, setupRole "joiner", privateSetup): email → wait while it is connected privately → the school
// WhatsApp groups → wait → done. Each optional, the second asked even after a no; by name; never the household's questions.
describe("a joiner's setup (owner 2026-12-10)", () => {
  const J_EMAIL = `${EMAIL_NEED}
${promised(`${EMAIL} Your Personal Assistant connects it with you privately.`)}`;
  const J_WA = `${JOINER_WHATSAPP_NEED}
${promised(JOINER_WHATSAPP_PROMISE)}`;
  const as = (personId: string, privateSetup: "email" | "whatsapp" | null = null) => ({ personId, setupRole: "joiner", privateSetup });
  const householdQs = [HOW, ADDRESS, CHECK_TIME, ACTIVITIES, ACTIVITIES_UPDATES, CONNECT_WHATSAPP, GMAIL];
  const noHousehold = (focus: string) => { for (const q of householdQs) expect(focus, q).not.toContain(q); };

  it("the full sequence: email, wait, the school groups, wait, done, by name, never a household question", async () => {
    const k = await bootKids();
    k.tasks.setHousehold(KIDS);
    let s = await k.op("status", { person: "Priya" }, as("p-priya"));
    expect(s.done).toBe(false);
    expect(s.focus).toContain(J_EMAIL);
    expect(s.focus).toContain("Ask Priya, by name, now");
    for (const t of ["setup_answered { item: \"email\" }, then connect_email {}", "connected already: tell them so if they would want to know, then call status and ask its next question in the same message", "setup_answered { item: \"email\", skipped: true }"]) expect(s.focus, t).toContain(t);
    noHousehold(s.focus);
    expect(s.focus).not.toContain("Agastya");

    expect((await k.op("setup_answered", { item: "email" }, as("p-priya"))).ok).toBe(true);
    s = await k.op("status", { person: "Priya" }, as("p-priya", "email"));
    expect(s.done).toBe(false);
    expect(s.focus).toContain("Waiting for Priya's email in their private chat. Ask nothing; when Flock's line that they connected arrives, call status.");
    expect(s.focus).not.toContain(J_WA);

    s = await k.op("status", { person: "Priya" }, as("p-priya"));
    expect(s.focus).toContain(J_WA);
    expect(s.focus).toContain("whatsapp_groups { action: \"connect\" }");
    noHousehold(s.focus);

    await k.op("setup_answered", { item: "whatsapp" }, as("p-priya"));
    s = await k.op("status", { person: "Priya" }, as("p-priya", "whatsapp"));
    expect(s.done).toBe(false);
    expect(s.focus).toContain("Waiting for Priya's WhatsApp in their private chat. Ask nothing");

    s = await k.op("status", { person: "Priya" }, as("p-priya"));
    expect(s.done).toBe(true);
    expect(s.focus).toContain("Read the family's WhatsApp groups");
    expect(s.focus).toContain("saying nothing about it");
    noHousehold(s.focus);
  });

  it("a no at each step still asks the next; done without a WhatsApp read", async () => {
    const k = await bootKids();
    await k.op("setup_answered", { item: "email", skipped: true }, as("p-priya"));
    let s = await k.op("status", { person: "Priya" }, as("p-priya"));
    expect(s.focus).toContain(J_WA);
    await k.op("setup_answered", { item: "whatsapp", skipped: true }, as("p-priya"));
    s = await k.op("status", { person: "Priya" }, as("p-priya"));
    expect(s.done).toBe(true);
    expect(s.focus).not.toContain("Read the family's WhatsApp groups");
  });

  it("two joiners stay separate, and the owner's household setup is untouched", async () => {
    const k = await bootKids();
    await k.op("setup_answered", { item: "email" }, as("p-a"));
    await k.op("setup_answered", { item: "whatsapp", skipped: true }, as("p-a"));
    expect((await k.op("status", { person: "A" }, as("p-a"))).done).toBe(true);
    const b = await k.op("status", { person: "B" }, as("p-b"));
    expect(b.focus).toContain(J_EMAIL);
    expect(b.focus).toContain("Ask B, by name, now");
    const owner = await k.op("status", { person: "Shiva" });
    expect(owner.focus).toContain(promised(EMAIL));
    expect(owner.focus).not.toContain(J_EMAIL);
    const meta = k.kit.sqlite.query("SELECT key FROM fc_meta WHERE key LIKE 'setup%' ORDER BY key").all().map((r: any) => r.key);
    expect(meta).toEqual(["setup:joiner:p-a"]);
  });

  it("a joiner may answer only email and whatsapp, and never school_updates", async () => {
    const k = await bootKids();
    for (const item of ["updates", "activities", "school_app"]) expect((await k.op("setup_answered", { item }, as("p-a"))).code).toBe("APP_REFUSED");
    expect((await k.op("school_updates", { channels: ["whatsapp"] }, as("p-a"))).code).toBe("APP_REFUSED");
    expect((await k.op("status", {}, { setupRole: "joiner" })).code).toBe("APP_REFUSED");
    expect(k.kit.sqlite.query("SELECT key FROM fc_meta WHERE key = 'setup'").get()).toBeNull();
  });

  it("no role header: the owner's flow exactly as before, even with a person id or a private setup", async () => {
    const k = await bootKids();
    const plain = await k.op("status", { person: "Shiva" });
    const withId = await k.op("status", { person: "Shiva" }, { personId: "p-shiva", privateSetup: "email" });
    expect(withId).toEqual(plain);
    expect((await k.op("setup_answered", { item: "email" }, { personId: "p-shiva" })).ok).toBe(true);
    expect((await k.op("status", {})).focus).toContain(HOW);
    expect(k.kit.sqlite.query("SELECT key FROM fc_meta WHERE key LIKE 'setup:joiner:%'").all()).toEqual([]);
  });
});
