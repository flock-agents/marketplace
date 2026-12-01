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

const ROOT = join(import.meta.dir, "..");
const manifest = JSON.parse(readFileSync(join(ROOT, "flock.app.json"), "utf8"));
const opNames: string[] = manifest.agentInterface.operations.map((o: { name: string }) => o.name);
const desc = (name: string) => manifest.agentInterface.operations.find((o: { name: string }) => o.name === name).description as string;

const HOW = "How does the school send updates: a WhatsApp group, a school app or email?";
const ADDRESS = "What's the web address you sign in to for the school app? The page you sign in on.";
const CHECK_TIME = "What time should I check the school app every day? I'd suggest 4 pm.";
const ACTIVITIES = "Any classes or activities outside school, like swimming or music? Tell me whose, the day and the time.";
const KIDS = { "household.people": [{ name: "Agastya", relation: "kid", group: "child", age: 8 }, { name: "Mira", relation: "kid", group: "child", age: 5 }, { name: "spouse", relation: "spouse", group: "adult" }] };

describe("the setup in the manifest", () => {
  it("offers \"Reminders for the kids' school and activities\", second", () => {
    expect(manifest.agentInterface.offer).toEqual({ label: "Reminders for the kids' school and activities", order: 2 });
  });

  it("declares a setup: status, the calendar-setup skill, and its tools, each an operation the app declares", () => {
    const setup = manifest.agentInterface.setup;
    expect(setup).toEqual({ status: "status", skill: "calendar-setup", tools: ["status", "school_updates", "setup_answered", "add_events", "get_events"] });
    for (const op of [setup.status, ...setup.tools]) expect(opNames, op).toContain(op);
  });

  it("publishes the skill with setup: true and ships its instructions", () => {
    expect(manifest.publishedSkills.find((s: { id: string }) => s.id === "calendar-setup")).toMatchObject({ id: "calendar-setup", setup: true });
    expect(existsSync(join(ROOT, "skills", "calendar-setup", "instructions.md"))).toBe(true);
  });

  it("the skill holds the questions word for word, no SMS, hands a school app to flock-helper, never asks the kids' names or ages", () => {
    const skill = readFileSync(join(ROOT, "skills", "calendar-setup", "instructions.md"), "utf8");
    expect(skill).toContain(HOW);
    expect(skill).toContain(ACTIVITIES);
    expect(skill).toContain("Never ask the kids' names or ages");
    expect(skill).toContain("flock-helper");
    expect(skill).toContain(CHECK_TIME);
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

describe("status: one question at a time", () => {
  it("first asks how the school sends updates, word for word (no SMS), with the kids from the sign-up page", async () => {
    const k = await boot();
    k.tasks.setHousehold(KIDS);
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

  it("works with no household facts (an older Flock) and says nothing about kids it does not know", async () => {
    const k = await boot();
    const s = await k.op("status", {});
    expect(s.focus).toContain(HOW);
    expect(s.focus).not.toContain("Kids at home");
  });

  it("a school app named: the next step hands it to flock-helper with a brief to write the skill, the kids and the app in it", async () => {
    const k = await boot();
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
      "what's new from school", "homework with the day each is due", "NOTHING_NEW",
      // Owner round 5: what is due or happens tomorrow goes first.
      "first, anything due or happening tomorrow",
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
    // Handed on: it waits for the school sign-in, then moves on to activities.
    expect((await k.op("setup_answered", { item: "school_app" })).ok).toBe(true);
    expect((await k.op("status", {})).focus).toContain("Waiting for their sign-in to MyClassBoard");
    expect((await k.op("setup_answered", { item: "school_sign_in" })).ok).toBe(true);
    const next = await k.op("status", {});
    expect(next.focus).toContain(ACTIVITIES);
    expect(next.focus).not.toContain("flock-helper");
  });

  it("a school app: never which one (owner, live run 7); the setup asks only its address, before the time, and names the app from it", async () => {
    const k = await boot();
    expect((await k.op("status", {})).focus).not.toContain("which one");
    expect((await k.op("school_updates", { channels: ["app"], words: "the school has an app" })).ok).toBe(true);
    const a = await k.op("status", {});
    expect(a.focus).toContain(`"${ADDRESS}"`);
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
    const k = await boot();
    await k.op("school_updates", { channels: ["app"], app: "Skool Diary", app_url: "https://parents.skooldiary.in" });
    await k.op("school_updates", { check_time: "16:00" });
    expect((await k.op("status", {})).focus).toContain("The school sends updates on Skool Diary");
  });

  it("an address with no scheme is kept with https://", async () => {
    const k = await boot();
    await k.op("school_updates", { channels: ["app"], app_url: "tcis.myclassboard.com" });
    await k.op("school_updates", { check_time: "16:00" });
    expect((await k.op("status", {})).focus).toContain("https://tcis.myclassboard.com");
  });

  it("the check time they give is the routine's; a time like 5:30 pm reads back plainly; a bad time is refused", async () => {
    const k = await boot();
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
    const k = await boot();
    await k.op("school_updates", { channels: ["app"], app: "Entab", app_url: "https://entab.example.org" });
    expect((await k.op("status", {})).focus).toContain("check_time: \"16:00\"");
  });

  it("after the hand-off it waits on the school sign-in: nothing new is sent, the link itself is resent on request, a skip gives the link for later", async () => {
    const k = await boot();
    await k.op("school_updates", { channels: ["app", "whatsapp", "email"], app_url: "https://tcis.myclassboard.com", check_time: "16:00" });
    const hand = await k.op("status", {});
    expect(hand.focus).toContain("flock-helper");
    expect(hand.focus).not.toContain("call status and ask its next question");
    await k.op("setup_answered", { item: "school_app" });
    const w = await k.op("status", {});
    expect(w.done).toBe(false);
    for (const t of ["Waiting for their sign-in to MyClassBoard", "send nothing else new", "resend the sign-in link itself", "never \"tap the card above\"",
      "setup_answered { item: \"school_sign_in\" }", "they say they signed in", "the plan reports it", "Flock's line that the sign-in is done",
      "setup_answered { item: \"school_sign_in\", skipped: true }", "\"You can sign in to MyClassBoard later: <the link>\""]) expect(w.focus, t).toContain(t);
    expect(w.focus).not.toContain("Shall I connect");
    expect(w.focus).not.toContain(ACTIVITIES);
    await k.op("setup_answered", { item: "school_sign_in", skipped: true });
    expect((await k.op("status", {})).focus).toContain("Shall I connect your WhatsApp now");
  });

  it("no wait when the school app was skipped", async () => {
    const k = await boot();
    await k.op("school_updates", { channels: ["app"], app_url: "https://tcis.myclassboard.com" });
    await k.op("setup_answered", { item: "school_app", skipped: true });
    expect((await k.op("status", {})).focus).toContain(ACTIVITIES);
  });

  it("a school app they would rather leave is skipped, and the setup goes on", async () => {
    const k = await boot();
    await k.op("school_updates", { channels: ["app"], app: "Entab", app_url: "https://entab.example.org" });
    await k.op("setup_answered", { item: "school_app", skipped: true });
    expect((await k.op("status", {})).focus).toContain(ACTIVITIES);
  });

  it("no passive line on save: school_updates says nothing about WhatsApp or Gmail (owner live run 6)", async () => {
    const k = await boot();
    const r = await k.op("school_updates", { channels: ["whatsapp", "email"], whatsapp_for: "activities", words: "whatsapp is for activities, emails too" });
    expect(r.ok).toBe(true);
    expect(r.say).toBeUndefined();
  });

  it("the live run's order: the school app first (time, then hand-off), then it asks to connect WhatsApp for the activity groups", async () => {
    const k = await boot();
    await k.op("school_updates", { channels: ["whatsapp", "app"], app: "MyClassBoard", app_url: "https://tcis.myclassboard.com", whatsapp_for: "activities", words: "whatsapp is for activities. app for school stuff" });
    expect((await k.op("status", {})).focus).toContain(CHECK_TIME);
    await k.op("school_updates", { check_time: "16:00" });
    expect((await k.op("status", {})).focus).toContain("flock-helper");
    await k.op("setup_answered", { item: "school_app" });
    // One sign-in finishes before the next (owner, live run 10): nothing about WhatsApp while the school sign-in is open.
    const wait = await k.op("status", {});
    expect(wait.focus).not.toContain("Shall I connect your WhatsApp");
    await k.op("setup_answered", { item: "school_sign_in" });
    const s = await k.op("status", {});
    expect(s.focus).toContain("\"Shall I connect your WhatsApp now, so I can read the activity groups?\"");
    expect(s.focus).not.toContain("school groups");
    // A yes: the setup records it first, then the existing connect (it ends the turn and goes to their Personal Assistant).
    expect(s.focus).toContain("setup_answered { item: \"whatsapp\" }, then whatsapp_groups { action: \"connect\" }");
    expect(s.focus).not.toContain(ACTIVITIES);
    await k.op("setup_answered", { item: "whatsapp" });
    expect((await k.op("status", {})).focus).toContain(ACTIVITIES);
  });

  it("the WhatsApp question follows what they said the groups are for: school, activities or both, never assumed", async () => {
    const ask = async (whatsapp_for?: string) => {
      const k = await boot();
      await k.op("school_updates", { channels: ["whatsapp"], ...(whatsapp_for ? { whatsapp_for } : {}) });
      return (await k.op("status", {})).focus as string;
    };
    expect(await ask("school")).toContain("so I can read the school groups?");
    expect(await ask("both")).toContain("so I can read the school and activity groups?");
    expect(await ask()).toContain("so I can read the groups you share with the family?");
    const k = await boot();
    expect(await k.op("school_updates", { channels: ["whatsapp"], whatsapp_for: "gym" })).toMatchObject({ code: "APP_REFUSED", status: 400 });
  });

  it("a no to WhatsApp is skipped, with one line on how to do it later; then email is asked the same way", async () => {
    const k = await boot();
    await k.op("school_updates", { channels: ["whatsapp", "email"], whatsapp_for: "school" });
    const w = await k.op("status", {});
    expect(w.focus).toContain("setup_answered { item: \"whatsapp\", skipped: true }");
    expect(w.focus).toContain("\"connect WhatsApp\"");
    await k.op("setup_answered", { item: "whatsapp", skipped: true });
    const e = await k.op("status", {});
    expect(e.focus).toContain("\"Shall I connect your Gmail now?\"");
    expect(e.focus).toContain("setup_answered { item: \"email\" }, then connect_email {}");
    expect(e.focus).toContain("\"connect Gmail\"");
    expect(e.focus).not.toContain(ACTIVITIES);
    await k.op("setup_answered", { item: "email" });
    expect((await k.op("status", {})).focus).toContain(ACTIVITIES);
  });

  it("email alone: asked to connect Gmail, then activities", async () => {
    const k = await boot();
    await k.op("school_updates", { channels: ["email"] });
    expect((await k.op("status", {})).focus).toContain("Shall I connect your Gmail now?");
    await k.op("setup_answered", { item: "email", skipped: true });
    expect((await k.op("status", {})).focus).toContain(ACTIVITIES);
  });

  it("refuses SMS and any other way; a school app needs no name", async () => {
    const k = await boot();
    for (const c of ["sms", "fax"]) {
      const bad = await k.op("school_updates", { channels: [c] });
      expect(bad).toMatchObject({ code: "APP_REFUSED", status: 400 });
      expect(bad.error).toContain("whatsapp, app, email");
    }
    expect((await k.op("status", {})).focus).toContain(HOW);
    expect((await k.op("school_updates", { channels: ["app"] })).ok).toBe(true);
  });

  it("activities go on weekly with a reminder an hour before unless they say otherwise; setup_answered closes the setup", async () => {
    const k = await boot({ now: () => new Date(2026, 10, 30, 10, 0) });
    k.tasks.setHousehold(KIDS);
    await k.op("school_updates", { channels: ["whatsapp"] });
    await k.op("setup_answered", { item: "whatsapp", skipped: true });
    const s = await k.op("status", {});
    for (const w of ["add_events", "weekdays", "reminder: 60"]) expect(s.focus, w).toContain(w);
    const added = await k.op("add_events", { events: [{ title: "Swimming", who: "Agastya", weekdays: ["Tue"], start_time: "17:00", reminder: 60 }] });
    expect(added.error).toBeUndefined();
    expect(k.rows("events").filter((e) => e.title === "Swimming").map((e) => [e.who, e.repeat, e.start_time, e.reminder_minutes])).toEqual([["Agastya", "weekly", "17:00", 60]]);
    expect((await k.op("setup_answered", { item: "activities" })).ok).toBe(true);
    const done = await k.op("status", {});
    expect(done.done).toBe(true);
    expect(done.focus).toContain("Nothing to ask");
  });

  it("skipping the first question goes straight to activities; none at all closes it", async () => {
    const k = await boot();
    await k.op("setup_answered", { item: "updates", skipped: true });
    expect((await k.op("status", {})).focus).toContain(ACTIVITIES);
    await k.op("setup_answered", { item: "activities" });
    expect((await k.op("status", {})).done).toBe(true);
  });

  it("refuses an item that is not the setup's", async () => {
    const k = await boot();
    const r = await k.op("setup_answered", { item: "sign_in" });
    expect(r).toMatchObject({ code: "APP_REFUSED", status: 400 });
    expect(r.error).toContain("updates, school_app, school_sign_in, whatsapp, email, activities");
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
