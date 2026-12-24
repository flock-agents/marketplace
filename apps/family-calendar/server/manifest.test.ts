// What the agent reads to use the app: the manifest's operations and instructions, and the guide. Every operation declared
// has a handler, the guide and the manifest name the fields the code reads, and each routine named has its handler.
import { describe, it, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { FIELDS, FIELDS_SECTION, OPERATION_NAMES, agentOps } from "./agentOps";
import { EVENT_FIELDS, MEMBER_FIELDS } from "./events";
import { ITEM_FIELDS, PLAN_MESSAGE, STEP_FIELDS } from "./calendar";
import { EVENT_TYPES, kindTable } from "./kinds";
import { routines } from "./routines";
import { boot } from "./testkit";

const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
const guide = readFileSync(join(import.meta.dir, "agent-guide.md"), "utf8");
const prompt = readFileSync(join(import.meta.dir, "plan-prep-prompt.md"), "utf8");
const instructions: string = manifest.agentInterface.instructions;
const operations: { name: string; description: string }[] = manifest.agentInterface.operations;
const desc = (name: string) => operations.find((o) => o.name === name)!.description;

describe("the agent's interface", () => {
  it("declares guide, add_events, import_events, plan_done, brief and get_events, each with a handler, and says what each takes", () => {
    expect(operations.map((o) => o.name).sort()).toEqual([...OPERATION_NAMES].sort());
    expect(OPERATION_NAMES).toEqual(["guide", "add_events", "import_events", "plan_done", "brief", "get_events", "trip_offer_answer", "trip_offer_events", "trip_offers", "get_booking_travellers", "status", "school_updates", "setup_answered", "school_portal_result"]);
    const handlers = agentOps(() => null as any, () => null as any);
    for (const o of operations) { expect(o.description, o.name).toContain("{"); expect(typeof handlers[o.name], o.name).toBe("function"); }
  });

  it("the manifest and the guide name every field the operations read", () => {
    for (const f of [...EVENT_FIELDS, ...MEMBER_FIELDS, "events", "members", "added_by"]) { expect(desc("add_events"), f).toContain(f); expect(guide, f).toContain(f); }
    for (const f of [...ITEM_FIELDS, "source", "label", "items"]) expect(desc("import_events"), f).toContain(f);
    for (const f of [...STEP_FIELDS, "planId", "event", "type"]) expect(desc("plan_done"), f).toContain(f);
    for (const f of ["kind", "morning", "evening", "todos_due", "changed", "new", "on_again", "moved", "new_time", "people_off", "days_off", "ends_on", "goes_on"]) expect(desc("brief"), f).toContain(f);
    // Booked or decided, never only discussed: said where the agent adds events and where a reading routine sends them.
    for (const op of ["add_events", "import_events"]) for (const f of ["booked or decided", "being compared", "never add a second", "meal plan", "parent-teacher meeting"]) expect(desc(op), `${op}: ${f}`).toContain(f);
    expect(readFileSync(join(import.meta.dir, "agent-guide.md"), "utf8")).toContain("booked or decided");
    expect(FIELDS.import_events.fields).toEqual(["source", "label", "items"]);
    expect(FIELDS_SECTION).toContain("- add_events { events: [{ title, who?, date?, end_date?, weekdays?, repeat?, monthly_by?, start_time?, end_time?, location?, notes?, reminder?, kind?, added_by? }], members?: [{ name, emoji?, colour? }], added_by? }");
    expect(FIELDS_SECTION).toContain("- plan_done { planId, events: [{ event, type, steps: [{ key, kind, title, due, due_time?, show_from?, why? }] }] }");
    expect(FIELDS_SECTION).toContain("- brief { kind: morning | evening }");
    for (const f of ["from", "to", "end_date", "repeat", "kind", "who", "62 days", "home or away"]) expect(desc("get_events"), f).toContain(f);
    expect(FIELDS_SECTION).toContain("- get_events { from: YYYY-MM-DD, to: YYYY-MM-DD }");
    for (const f of ["offer_id", "answer", "yes", "no"]) expect(desc("trip_offer_answer"), f).toContain(f);
    for (const f of ["offer_id", "match", "start_time", "location", "sources"]) expect(desc("trip_offer_events"), f).toContain(f);
    expect(FIELDS_SECTION).toContain("- trip_offer_answer { offer_id, answer: yes | no }");
    expect(FIELDS_SECTION).toContain("- trip_offer_events { offer_id }");
    for (const f of ["offer_id", "handed", "yes", "events", "whether the family was asked is in your chat, not here"]) expect(desc("trip_offers"), f).toContain(f);
    expect(FIELDS_SECTION).toContain("- trip_offers {}");
  });

  it("an operation refuses a field it does not take, with its field list", async () => {
    const k = await boot();
    const r = await k.op("brief", { kind: "morning", day: "2026-11-23" });
    expect(r).toMatchObject({ code: "APP_REFUSED", status: 400 });
    expect(r.error).toContain("brief does not take day");
  });

  it("the guide operation answers the guide with the fields at its end, and its own example is taken as written", async () => {
    const k = await boot({ now: () => new Date(2026, 10, 20, 17, 30) });
    const g = (await k.op("guide")).guide as string;
    expect(g).toStartWith("# Family Calendar: the agent's guide");
    expect(g.trimEnd().endsWith(FIELDS_SECTION)).toBe(true);
    // The example in the guide is a call the app accepts: an example that is refused teaches the wrong shape.
    const example = /```\nadd_events (\{[\s\S]*?\})\n```/.exec(guide)![1];
    const r = await k.op("add_events", new Function(`return (${example})`)());
    expect(r.error).toBeUndefined();
    expect(r).toMatchObject({ added: 5, members_added: ["Agastya", "Gowri Shankar", "Ankita"] });
    expect(r.events.map((e: any) => [e.title, e.reminder_minutes, e.added_by])).toEqual([
      ["Skating class", null, "Shiva"], ["Skating class", null, "Shiva"], ["Art class", null, "Shiva"], ["Dentist", 60, "Shiva"], ["Grandma's birthday", null, "Shiva"]]);
  });

  it("says the calendar holds events, to-dos come from plan-prep, never a reminder row, and what the app sends itself", () => {
    for (const text of [guide.replace(/\s+/g, " "), instructions]) {
      expect(text).toContain("add_events");
      expect(text).toContain("plan_done");
      expect(text).toMatch(/[Nn]ever write events, members or to-dos|never write events or members/);
      expect(text).toMatch(/never (make )?a reminder row/);
      expect(text).toMatch(/when (they|nudges) come due/);
      expect(text).not.toMatch(/evening before"? reminder|reminder: "evening before"/);
    }
    expect(guide).toContain("## The calendar holds events");
    expect(guide).toContain("## What the app wakes you for");
    expect(instructions.length).toBeLessThanOrEqual(1400);
    for (const t of [guide, instructions, prompt, ...operations.map((o) => o.description)]) expect(t).not.toContain("—");
  });

  it("the routines the manifest names have their handlers, run by the app; plan-prep carries the planning prompt", () => {
    expect(manifest.routines.map((r: any) => r.id)).toEqual(["due-reminders", "plan-prep", "trip-offer"]);
    expect(manifest.routines[0]).toMatchObject({ id: "due-reminders", handler: "due-reminders", executionMode: "app-relay", trigger: { type: "schedule", cron: "5 0 * * *" },
      postWhen: "always" });   // Flock's own words for the default ("if_new") would invite silence on a reminder
    expect(manifest.routines[1]).toMatchObject({ id: "plan-prep", handler: "plan-prep", executionMode: "app-relay", trigger: { type: "schedule", cron: "20 6 * * *" } });
    expect(manifest.routines[1].prompt).toBe(prompt.trimEnd());
    expect(Object.keys(routines).sort()).toEqual(["due-reminders", "plan-prep", "trip-offer"]);
    expect(manifest.routines[2]).toMatchObject({ id: "trip-offer", handler: "trip-offer", executionMode: "app-relay", trigger: { type: "schedule", cron: "35 9 * * *" } });
    for (const r of manifest.routines) expect(r.description).not.toContain("evening before");
  });

  // 4.3.0 (owner 2026-12-10): a second person's setup comes from the app's own status, one question at a time, not from
  // a manifest list Flock posts: setupJoiner is gone, setup.joiner opts in with the joiner's tools.
  it("has no setupJoiner; setup.joiner declares the joiner's tools, each an operation; the owner's setup is unchanged", () => {
    expect(manifest.setupJoiner).toBeUndefined();
    expect(manifest.agentInterface.setup.joiner).toEqual({ tools: ["status", "setup_answered"] });
    for (const op of manifest.agentInterface.setup.joiner.tools) expect(operations.map((o) => o.name), op).toContain(op);
    expect(manifest.agentInterface.setup).toMatchObject({ status: "status", skill: "calendar-setup", tools: ["status", "school_updates", "setup_answered", "add_events", "get_events"] });
    expect(manifest.version).toBe("4.4.6-beta.1");
    // Not customizable (soft-and-hard app updates, 2026-12-16): every copy runs this code.
    expect(manifest.customizable).toBe(false);
    expect(manifest.minFlockVersion).toBe("0.34.0");
  });

  // 3.6.1 (Butler 1.13.0: its SOUL is personality only): the Butler always has these instructions, so the reminder
  // and trip rules its old SOUL held live here, and the guide says how a trip offer is answered.
  it("a 'remind us' is a todos TODO, never add_events; a trip asked in chat is a new Trip Planner at once", () => {
    const g = guide.replace(/\s+/g, " ");
    expect(instructions).toContain('A "remind us" is a todos TODO in the chat it was asked in, never add_events.');
    expect(g).toContain("is a TODO made with your todos skill in the chat it was asked in, never an event: never `add_events` for it.");
    expect(instructions).toContain('A trip asked for in chat is a new Trip Planner at once (member_choose_help { app: "trip-planner", new_copy: true, name }), never a plan, card or mini app in chat.');
    expect(g).toContain('**A trip asked for in chat** is the same: a new Trip Planner at once, with `member_choose_help { app: "trip-planner", new_copy: true, name }`, never a plan, a card or a mini app in the chat.');
  });

  it("the app hands over facts and posts nothing itself: the words are the agent's, and a reminder is always told (owner 2026-12-21)", () => {
    const g = guide.replace(/\s+/g, " ");
    expect(manifest.chat).toEqual({ placement: "side" });   // no chat.say
    expect(instructions).toContain("with the facts: tell each one, in your own words");
    for (const t of [instructions, g, FIELDS_SECTION, ...manifest.agentInterface.operations.map((o: { description: string }) => o.description)]) expect(t).not.toMatch(/word for word|as it is to/);
    expect(g).toContain("Tell every one of them: a reminder is never yours to leave out. The words are yours; names, dates, times and places stay as given.");
    expect(manifest.routines[0].description).toContain("Every reminder is told; the agent words it.");
    expect(manifest.routines[0].description).not.toContain("leaves out");
    expect(g).toContain("tell the family you can keep a trip dashboard for it, if and how you judge best, and never ask twice about the same trip.");
    expect(g).toContain("match the trip they mean, and store the answer with `trip_offer_answer`");
    expect(g).toContain("Yes: make that trip's app at once, as its `next` says, one per offer, in that chat");
    expect(g).toContain("Not now, or anything else: answer no and say nothing more.");
    for (const t of [guide, desc("trip_offer_answer"), desc("trip_offers"), FIELDS_SECTION]) expect(t).not.toContain("trip-offer wake");
  });

  it("plan-prep never posts: its final reply is exactly NOTHING_NEW, never a bookkeeping line (owner 2026-11-29)", () => {
    expect(prompt).toContain("end your turn with exactly `NOTHING_NEW`");
    expect(prompt).not.toContain("Planned 3 events");
    expect(PLAN_MESSAGE).toContain("reply exactly NOTHING_NEW");
  });

  it("the planning prompt is Calendar Desk's rules for a family: the kinds table as plan_done checks it, ties first, never ask", () => {
    for (const w of ["buy", "pay", "sign and return", "send", "book", "collect", "Nothing is the usual answer", "At most 3 steps", "plan_done", "planId", "show_from", "closed",
      "GET /api/internal/todos", "PATCH /api/internal/todos/<id>", "**Long lead.**", "You never ask", "SAME `key`", "covered by a TODO"]) expect(prompt, w).toContain(w);
    expect(prompt).toContain(`<!-- kinds -->\n${kindTable()}\n<!-- /kinds -->`);
    for (const t of EVENT_TYPES) expect(prompt, t).toContain(`\`${t}\``);
    for (const k of ["sign-and-return", "buy-for-event", "send-to-school", "payment", "documents", "gift"]) expect(prompt, k).toContain(`\`${k}\``);
  });
});
