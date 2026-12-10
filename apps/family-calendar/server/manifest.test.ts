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
    expect(OPERATION_NAMES).toEqual(["guide", "add_events", "import_events", "plan_done", "brief", "get_events", "trip_offer_answer", "trip_offer_events", "trip_offers", "get_booking_travellers", "status", "school_updates", "setup_answered"]);
    const handlers = agentOps(() => null as any, () => null as any);
    for (const o of operations) { expect(o.description, o.name).toContain("{"); expect(typeof handlers[o.name], o.name).toBe("function"); }
  });

  it("the manifest and the guide name every field the operations read", () => {
    for (const f of [...EVENT_FIELDS, ...MEMBER_FIELDS, "events", "members", "added_by"]) { expect(desc("add_events"), f).toContain(f); expect(guide, f).toContain(f); }
    for (const f of [...ITEM_FIELDS, "source", "label", "items"]) expect(desc("import_events"), f).toContain(f);
    for (const f of [...STEP_FIELDS, "planId", "event", "type"]) expect(desc("plan_done"), f).toContain(f);
    for (const f of ["kind", "morning", "evening", "todos_due", "changed", "new"]) expect(desc("brief"), f).toContain(f);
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
    for (const f of ["offer_id", "asked", "yes", "line"]) expect(desc("trip_offers"), f).toContain(f);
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
      expect(text).toMatch(/[Ee]very 15 minutes/);
      expect(text).not.toMatch(/evening before"? reminder|reminder: "evening before"/);
    }
    expect(guide).toContain("## The calendar holds events");
    expect(guide).toContain("## What the app sends on its own");
    expect(instructions.length).toBeLessThanOrEqual(1200);
    for (const t of [guide, instructions, prompt, ...operations.map((o) => o.description)]) expect(t).not.toContain("—");
  });

  it("the routines the manifest names have their handlers, run by the app; plan-prep carries the planning prompt", () => {
    expect(manifest.routines.map((r: any) => r.id)).toEqual(["due-reminders", "plan-prep", "trip-offer"]);
    expect(manifest.routines[0]).toMatchObject({ id: "due-reminders", handler: "due-reminders", executionMode: "app-relay", trigger: { type: "schedule", cron: "*/15 * * * *" } });
    expect(manifest.routines[1]).toMatchObject({ id: "plan-prep", handler: "plan-prep", executionMode: "app-relay", trigger: { type: "schedule", cron: "20 * * * *" } });
    expect(manifest.routines[1].prompt).toBe(prompt.trimEnd());
    expect(Object.keys(routines).sort()).toEqual(["due-reminders", "plan-prep", "trip-offer"]);
    expect(manifest.routines[2]).toMatchObject({ id: "trip-offer", handler: "trip-offer", executionMode: "app-relay", trigger: { type: "schedule", cron: "35 * * * *" } });
    for (const r of manifest.routines) expect(r.description).not.toContain("evening before");
  });

  // 3.6.0-beta.1 (owner 2026-12-03): when someone joins the family group, Flock writes "<who> has set up Family Calendar here
  // for ..." and follows it with the first question alone: no intro sentence, no link (a WhatsApp group message). Only family-related
  // updates come to the calendar, never the whole mailbox or chats; a yes has their own Personal Assistant connect them privately.
  // 4.2.1 (owner 2026-12-10: "connect email, come back, connect whatsapp, come back"; the second parent may have nothing to add):
  // two yes-or-no questions, asked one at a time by Flock: their email, then the school and class WhatsApp groups, each optional.
  it("the family-group joiner gets two plain questions, one at a time: their email, then the school WhatsApp groups, each connected privately on its own", () => {
    const joiner: { id: string; when?: string; fixed?: boolean; ask: string; reask?: string; yes?: unknown[]; no?: unknown[]; help?: string }[] = manifest.setupJoiner;
    expect(joiner.map((q) => [q.id, q.when, q.fixed])).toEqual([["ownUpdates", "ctx.group", true], ["schoolGroups", "ctx.group", true]]);
    const [email, groups] = joiner;
    // Owner 2026-12-06: email first, with the setup's own promise.
    expect(email.ask.startsWith("Connect your email and I'll only send family updates to the group: school, classes, trips and family plans. Nothing else from your mail is shared.")).toBe(true);
    expect(email.ask).not.toContain("WhatsApp");
    expect(email.yes).toEqual([{ do: "connect_private", services: ["gmail"] }]);
    expect(email.help).toContain("never the whole mailbox");
    for (const w of ["school and class WhatsApp groups", "never the rest of your chats"]) expect(groups.ask).toContain(w);
    expect(groups.ask).not.toMatch(/\bemail\b/i);
    expect(groups.yes).toEqual([{ do: "connect_private", services: ["whatsapp"] }]);
    for (const q of joiner) {
      expect(q.ask).not.toContain("Family Calendar");
      for (const w of ["Personal Assistant", "privately", "Shall I?"]) expect(q.ask).toContain(w);
      expect(`${q.ask} ${q.reask}`).not.toMatch(/\{\{|https?:|—/);
      expect((q.reask ?? "").length).toBeGreaterThan(0);
      expect(q.no).toEqual([]);
      expect(q.help).toContain("no / later: nothing more.");
    }
    // The owner's own setup is unchanged: the calendar-setup skill and its tools.
    expect(manifest.agentInterface.setup).toMatchObject({ skill: "calendar-setup" });
  });

  // 3.6.1 (Butler 1.13.0: its SOUL is personality only): the Butler always has these instructions, so the reminder
  // and trip rules its old SOUL held live here, and the guide says how the app's own offer lines are answered.
  it("a 'remind us' is a todos TODO, never add_events; a trip asked in chat is a new Trip Planner at once", () => {
    const g = guide.replace(/\s+/g, " ");
    expect(instructions).toContain('A "remind us" is a todos TODO in the chat it was asked in, never add_events.');
    expect(g).toContain("is a TODO made with your todos skill in the chat it was asked in, never an event: never `add_events` for it.");
    expect(instructions).toContain('A trip asked for in chat is a new Trip Planner at once (member_choose_help { app: "trip-planner", new_copy: true, name }), never a plan, card or mini app in chat.');
    expect(g).toContain('**A trip asked for in chat** is the same: a new Trip Planner at once, with `member_choose_help { app: "trip-planner", new_copy: true, name }`, never a plan, a card or a mini app in the chat.');
  });

  it("the app posts its trip offers itself: the guide never has the agent send one, and an answer is found with trip_offers", () => {
    const g = guide.replace(/\s+/g, " ");
    expect(g).toContain("The app posts the offer's `line` itself in the family group, in your name, plain text with no link");
    expect(g).toContain("Never send an offer line yourself, and never ask twice about the same trip.");
    expect(g).toContain("match the line they said yes to, and answer it with `trip_offer_answer`");
    expect(g).toContain("Yes: make that trip's app at once, as its `next` says, one per offer, in that chat");
    expect(g).toContain("Not now, or anything else: answer no and say nothing more.");
    expect(g).not.toMatch(/wakes you with each offer|Send it to the family as plain text/);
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
