// Family Butler template: the briefs come from the Family Calendar's `brief` operation and go to the family group
// (contract docs/specs/2026-11-22-family-calendar-3-contract.md, "brief op" and "L4").
//
// Run: bun test templates/family-butler. With a Flock checkout, Flock's own template validator runs too:
// FLOCK_APP_DIR=<flock>/flock-app bun test templates/family-butler.
import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "fs";
import { join } from "path";

const dir = join(import.meta.dir, "..");
const read = (f: string) => readFileSync(join(dir, f), "utf8");
const manifest = JSON.parse(read("flock.template.json"));
const suggestions = JSON.parse(read("SUGGESTIONS.json"));
const catalog = JSON.parse(readFileSync(join(dir, "../../catalog.json"), "utf8"));
const samples = JSON.parse(read("tests/brief-samples.json")).samples as Array<{
  name: string; kind: "morning" | "evening"; payload: any; groupTodos?: any[]; expect: { nothing?: boolean; mentions?: unknown[]; absent?: string[] };
}>;

const task = (name: string) => manifest.tasks.find((t: any) => t.name === name);
const morning = task("Morning Briefing");
const evening = task("Evening Reminder");

describe("1.11.14 (live 35871): Butler never hands the family's asks on", () => {
  it("never hands any ask to the Personal Assistant or another agent: trip setup, sharing, anything else; a refusal is one plain line, then stop", () => {
    const soul = read("SOUL.md");
    const dont = soul.slice(soul.indexOf("## What You Don't Do"), soul.indexOf("---", soul.indexOf("## What You Don't Do")));
    expect(dont).toContain("You don't hand any of the family's asks on to the Personal Assistant or any other agent: a trip's setup, sharing an app, or anything else, except these two");
    expect(dont).toContain("If a tool refuses, tell the family in one plain line what the refusal says is needed, then stop");
    // Live 35871: share_app refused, then a delegate to the PA: named so it is never read as allowed.
    expect(dont).toContain("never ask the Personal Assistant to do it instead");
  });
  it("except these two, named and narrow: a brand-new app the Flock Assistant builds only when no app fits (a trip is always Trip Planner); a person's own accounts go to their PA", () => {
    const soul = read("SOUL.md");
    const dont = soul.slice(soul.indexOf("## What You Don't Do"), soul.indexOf("---", soul.indexOf("## What You Don't Do")));
    expect(dont).toContain("except these two:");
    expect(dont).toContain("a brand-new app goes to the Flock Assistant only when no installed or marketplace app fits; never for something an existing app covers: a trip is always Trip Planner, never a build");
    expect(dont).toContain("a person's own accounts (their mail, their own calendar, their WhatsApp) go to their Personal Assistant");
    // The build line says the same: only when no app fits.
    expect(soul).toContain("Only when no installed or marketplace app fits: never for something an existing app covers (a trip is always Trip Planner: live 35895 sent a \"trip dashboard\" build to the Flock Assistant).");
  });
});

describe("a direct chat (Butler-first, 1.10.0)", () => {
  it("is named Butler, and the SOUL covers a direct chat and holds no one's own accounts", () => {
    const soul = read("SOUL.md");
    expect(manifest.name).toBe("Butler");
    expect(soul).toContain("# Butler");
    expect(soul).toContain("**In a direct chat:**");
    expect(soul).toContain("you hold no one's own accounts");
    expect(soul).toContain("never offer to connect or reconnect one");
    expect(soul).not.toContain("Family Butler");
  });
});

describe("version", () => {
  it("is 1.11.15 in the manifest, the changelog's newest entry and the catalog", () => {
    expect(manifest.version).toBe("1.11.15");
    expect(read("CHANGELOG.md")).toMatch(/^# Changelog\n\n## 1\.11\.15\n/);
    const entry = catalog.items.find((i: any) => i.slug === "family-butler");
    expect(entry.latestVersion).toBe("1.11.15");
    expect(entry.latestTag).toBe("family-butler-v1.11.15");
  });
});

describe("task 24: Butler names a trip the way a person would", () => {
  const soul = read("SOUL.md");
  const section = soul.slice(soul.indexOf("## Trips from the calendar"));
  it("asks for the app by a short, warm name and sets the trip's name, never a list of places", () => {
    expect(section).toContain("set_trip_name");
    for (const example of ["Eurotrip in summer", "Christmas in Varkala"]) expect(section).toContain(example);
    expect(section).toMatch(/never a list of places/i);
    expect(section).toContain("`name`: the trip's name");
  });
});

describe("trips from the calendar", () => {
  const soul = read("SOUL.md");
  const section = soul.split("## Trips from the calendar")[1]?.split("\n---")[0] ?? "";
  it("the SOUL has the section, naming the offer ops and the trip app's ops", () => {
    expect(section).not.toBe("");
    for (const op of ["trip_offer_answer", "trip_offer_events", "set_route", "add_booking"]) expect(section).toContain(op);
  });
  it("1.11.5: on yes, until the app is ready it only says the dashboard is coming, asking none of its questions", () => {
    expect(section).toContain("Until the app is ready, say in one line that the trip's dashboard is coming");
    expect(section).toContain("ask none of its questions");
  });
  it("1.11.6: a trip asked for in chat is a new Trip Planner at once, never a plan or mini app in the chat (Task 6 sim)", () => {
    // Live: "Plan a family trip to Coorg …" in the Family group got a chat MiniApp block and no Trip Planner.
    expect(section).toContain("someone asks you to plan a trip");
    expect(section).toContain("never a plan, a card or a mini app in the chat instead");
  });
  it("1.11.7: a leg or stay's options come from the trip app's find with their words, never straight from the search tool", () => {
    expect(section).toContain("`find { row_id, ask }`");
    expect(section).toContain("`ask` their own words");
    expect(section).toContain("Never show options straight from the search tool");
    expect(section).not.toContain("add_candidates");
  });
  it("1.11.9 (c, live 35895): \"Kerala instead\" switches this trip; \"also look at Kerala\" is a second plan; unclear, ask once", () => {
    expect(section).toContain("a correction (\"Kerala instead\", \"actually Kerala\") is the same trip: the trip app's `set_brief` with the new place and `replace: true`, then its `set_route`; never a second app.");
    expect(section).toContain("A comparison (\"also look at Kerala\", \"compare Kerala and Europe\", \"Kerala or Europe?\") is a second plan: `member_choose_help { app: \"trip-planner\", new_copy: true, name }`.");
    expect(section).toContain("ask once: \"Switch this trip to Kerala, or keep Europe and make a second plan to compare?\"");
  });
  it("1.11.9 (c): a second plan is filled from what is known and asked back once, never the whole questionnaire; plans side by side", () => {
    expect(section).toContain("never asks the whole setup again");
    expect(section).toContain("as `known`, then the setup asks them back once");
    expect(section).toContain("side by side: dates, total so far, travel time, what is still open");
    expect(section).toContain("ask whether to remove the other");
  });
  it("1.11.10 (live 35871): a trip's setup and an offer's Yes are never handed to the Personal Assistant or any agent; a refused new copy is one plain line", () => {
    expect(section).toContain("Never hand a trip's setup or a trip offer's Yes to the Personal Assistant or any other agent");
    expect(section).toContain("If `member_choose_help` with `new_copy` is refused, tell the family in one plain line what is needed, as the refusal says, and stop");
  });
  it("1.11.13 (Flock 7a15ad144): a trip's setup ends with the app's say, then its intro once, in the group or a DM alike", () => {
    expect(section).toContain("send the app's `say` at once, then its `intro` right after it, word for word");
    expect(section).toContain("in the family group or a person's own chat alike, and the intro only once");
    expect(section).not.toContain("never in the family group");
  });
  it("1.11.9 (b, live 35895): trains one way and flights the other is asked, never assumed; the answer is saved and found again", () => {
    expect(section).toContain("Fly both ways, or go by train both ways?");
    expect(section).toContain("save their answer with the trip app's `set_brief { travel_modes }`, then `find` for the legs");
  });
  it("1.11.9 (review TP-8): a name Butler made from the trip's place and month goes with auto: true; a family's name without", () => {
    expect(section).toContain("`set_trip_name` with the same name, and `auto: true` when you made it from the trip's place and month");
    expect(section).toContain("leave `auto` out for a name the family chose");
  });
  it("1.11.8: travellers are everyone any booking names, each booking its own names (Task 6b sim: Gowri on the flight was dropped)", () => {
    // Live: the Hyderabad flight mail named Gowri, the train back did not; Butler passed the train's three to the route and the
    // flight, asked back "2 adults, 1 child (6)", and a family "yes" hid the miss.
    expect(section).toContain("`travellers`: everyone any of the trip's bookings names");
    expect(section).toContain("never one booking's list");
    expect(section).toContain("each `add_booking`'s `travellers` are the names its own event lists");
  });
  it("1.11.5: the way home ends the route at home, never a stop (Task 6 sim: a train back to Yelahanka became a stop)", () => {
    expect(section).toContain("end = home, where the way home arrives");
    expect(section).toContain("never a stop of its own");
  });
  it("1.11.12 (live 35871): one short line on Yes, then nothing until the ask-back; no promises of no questions, no tool steps, no waiting line", () => {
    expect(section).toContain("On a Yes, say one short line (\"Setting up both dashboards\"), then nothing until you ask back");
    expect(section).toContain("Never promise there will be no questions");
    expect(section).toContain("never narrate your steps in the group (\"Now adding the three bookings\")");
    expect(section).toContain("never post a line that you are waiting for them after you have asked");
    expect(section).toContain("Two trips' ask-backs may go in one message");
  });
  it("1.11.12 (live 35871): a journey's arrival time comes from its event; with none, the arrival day alone, never a made-up time", () => {
    expect(section).toContain("arrive_at is the event's end_date and end_time; with no end_time, the arrival day alone (YYYY-MM-DD), never a made-up time");
  });
  it("1.11.11 (Family Calendar 3.3.0, live 35871): the calendar posts the offer line itself; Butler never re-sends it, and an answer to a line it did not write is looked up in trip_offers", () => {
    expect(section).toContain("The Family Calendar posts the line itself in the family group");
    expect(section).toContain("never send an offer line yourself");
    expect(section).toContain("an answer to a line you did not write: find its `offer_id` with the Family Calendar's `trip_offers`");
  });
  it("yes (1.11.4): answers yes, makes its own Trip Planner copy in this chat with the trip's name, then fills it with known marks", () => {
    expect(section).toContain("`trip_offer_answer` with yes");
    expect(section).toContain('member_choose_help { app: "trip-planner", new_copy: true, name }');
    expect(section).toContain("in this chat");
    expect(section).toContain("A name already being made is refused");
    expect(section).toContain("`known`");
    expect(section).toContain("Then follow the setup-focus block.");
    expect(section).toContain("source `email`");
    expect(section).toContain("unlinked");
    expect(section).not.toContain("ask the Flock Assistant for the app");
    expect(section).not.toContain("customise step");
  });
  it("a trip asked for in chat is the same, with no offer, and what they said is saved without known", () => {
    expect(section).toContain("A trip asked for in chat");
    expect(section).toContain("saved without `known`");
  });
  it("names and ages: household facts without known, memory only with known, ages kept with household_fact once who is confirmed", () => {
    expect(section).toContain("household facts");
    expect(section).toContain("only in your memory");
    expect(section).toContain("`household_fact`");
    expect(section).toContain('"Agastya, 6 (Nov 2026)"');
  });
  it("an answer in the family chat finds its offer with trip_offers; no cancelled booking", () => {
    expect(section).toContain("`trip_offers`");
    expect(section).toContain("match the line they said yes to");
    expect(section).toContain("never one whose event is cancelled");
  });
  it("add_booking: ref is the booking reference (PNR) from the event's sources, changed_at the event's own", () => {
    expect(section).toContain("`ref`");
    expect(section).toMatch(/PNR/);
    expect(section).toContain("`sources[].match`");
    expect(section).toContain("never the email's Message-ID");
    expect(section).toContain("`changed_at`");
  });
  it("Not now or anything else: answers no and says nothing more", () => {
    expect(section).toContain("`trip_offer_answer` with no");
    expect(section).toContain("say nothing more");
  });
  it("never sends a link on WhatsApp", () => {
    expect(section).toContain("no link");
    expect(section).not.toMatch(/send (them |the family )?(a |the )?link/i);
  });
  it("README and CHANGELOG say so", () => {
    expect(read("README.md")).toContain("trip dashboard");
    expect(read("CHANGELOG.md")).toContain("Trip Planner");
  });
});

describe("what I do", () => {
  it("answers what-can-you-do from a short family-focused section", () => {
    const soul = read("SOUL.md");
    expect(soul).toContain("## What I do");
    expect(soul).toContain("goes to your Personal Assistant");
  });
});

describe("apps", () => {
  it("sets up the Family Calendar, paired with Family Butler, and keeps the Meal Planner", () => {
    expect(manifest.apps).toContainEqual({ slug: "family-calendar", name: "Family Calendar", required: true });
    expect(manifest.apps.map((a: any) => a.slug)).toContain("planner");
    expect(suggestions.apps.map((a: any) => a.slug)).toContain("family-calendar");
  });
});

describe("google-calendar is gone", () => {
  for (const f of ["flock.template.json", "SUGGESTIONS.json", "README.md", "SOUL.md"]) {
    it(`${f} does not name it`, () => {
      expect(read(f)).not.toContain("google-calendar");
    });
  }
  it("no skill, task prompt or suggestion reads a Google calendar", () => {
    expect(manifest.skills.map((s: any) => s.skillId)).not.toContain("google-calendar");
    for (const t of manifest.tasks) expect(t.prompt.toLowerCase()).not.toContain("google");
  });
});

describe("reminders are group TODOs", () => {
  const soul = read("SOUL.md");
  it("the reminders skill is gone and the todos skill is in", () => {
    const ids = manifest.skills.map((s: any) => s.skillId);
    expect(ids).not.toContain("reminders");
    expect(ids).toContain("todos");
    expect(suggestions.skills.map((s: any) => s.slug)).toContain("todos");
    expect(read("README.md")).not.toMatch(/\| reminders \|/);
  });

  it("the SOUL makes 'remind us' a TODO in the chat it was asked in, through the todos call, at the time asked", () => {
    expect(soul).toContain('"Remind us about X" is a TODO made from the chat it was asked in (the family group, or your direct chat)');
    expect(soul).toContain("`POST /api/internal/todos`");
    expect(soul).toContain("A day with no time: 9 am, and say the time you set");
    expect(soul).toContain('No date at all: ask once, "When?"');
  });

  it("the SOUL never puts a reminder on the Family Calendar", () => {
    expect(soul).toContain("Never the Family Calendar for a reminder");
    expect(soul).toContain("The calendar is for events (its add_events)");
  });
});

describe("the briefs", () => {
  it("are the two tasks, at 8 am and 9 pm IST", () => {
    expect(manifest.tasks.map((t: any) => t.name)).toEqual(["Morning Briefing", "Evening Reminder"]);
    expect(morning.schedule).toBe("0 8 * * *");
    expect(evening.schedule).toBe("0 21 * * *");
    for (const t of [morning, evening]) expect(t.timezone).toBe("Asia/Kolkata");
  });

  it("the morning one calls brief with kind morning, and only that", () => {
    expect(morning.prompt).toContain("/ops/brief");
    expect(morning.prompt).toContain('{"kind":"morning"}');
    expect(morning.prompt).not.toContain('"kind":"evening"');
  });

  it("the evening one calls brief with kind evening, and only that", () => {
    expect(evening.prompt).toContain("/ops/brief");
    expect(evening.prompt).toContain('{"kind":"evening"}');
    expect(evening.prompt).not.toContain('"kind":"morning"');
  });

  it("each reads the brief once (the call moves the calendar's mark)", () => {
    for (const t of [morning, evening]) expect(t.prompt).toMatch(/Call it once/);
  });

  it("say nothing when every list is empty: NOTHING_NEW, which Flock never posts", () => {
    for (const t of [morning, evening]) {
      expect(t.prompt).toContain("`events`, `changed`, `new` and `todos_due` are all empty and you kept no group TODO, reply exactly NOTHING_NEW");
    }
    expect(morning.prompt).toContain("Weather alone is never a brief");
  });

  it("each also reads the group's own TODOs, from the brief's run in the group", () => {
    for (const t of [morning, evening]) {
      expect(t.prompt).toContain("`GET /api/internal/todos?upcoming=1`");
      expect(t.prompt).toContain("`due` is epoch milliseconds");
      expect(t.prompt).toContain("If this call fails, go on without them.");
      expect(t.prompt).toContain("once each (a group TODO with the same title as a calendar to-do is one item)");
    }
  });

  it("morning: group TODOs due today or overdue join To do, 5 in all; evening: those due tomorrow join Due tomorrow", () => {
    expect(morning.prompt).toContain("Keep those due today or earlier");
    expect(morning.prompt).toContain("\"To do:\" each of `todos_due` and each group TODO you kept");
    expect(morning.prompt).toContain("At most 5 in all");
    expect(evening.prompt).toContain("Keep those due on the brief's `day` (tomorrow)");
    expect(evening.prompt).toContain("\"Due tomorrow:\" each of `todos_due` and each group TODO you kept");
  });

  it("weather stays in the morning one only", () => {
    expect(morning.prompt.toLowerCase()).toContain("weather");
    expect(evening.prompt.toLowerCase()).not.toContain("weather");
  });

  it("morning: the weather comes from WebSearch for the family's city, and is left out quietly without one", () => {
    // Every regular Flock agent has the CLI's WebSearch (permissions.ts AGENT_BUILTIN_TOOLS); no weather skill exists.
    expect(morning.prompt).toContain("Get it with your WebSearch tool");
    expect(morning.prompt).toContain("never guess the city from the brief's `timezone`");
    expect(morning.prompt).toContain("leave the line out and say nothing about it");
    expect(suggestions.skills.map((s: any) => s.slug)).not.toContain("weather");
  });

  it("the evening one also tells the changes and new dates (its call moves the mark past them)", () => {
    expect(evening.prompt).toContain("each of `changed`");
    expect(evening.prompt).toContain("each of `new`");
    expect(evening.prompt).toContain("each of `todos_due`");
  });

  it("go to the family group: deliverTo null, so Flock's binding of Family Butler's routines to the Family group decides", () => {
    // A string here would name one channel destination (a Telegram chat), not the group (groups/rooms.ts
    // bindAgentRoutinesToRoom moves every Family Butler cron into the Family group's session).
    for (const t of [morning, evening]) {
      expect(t.deliverTo).toBeNull();
      expect(t.prompt).toContain("for the family group");
    }
  });

  it("run on Family Butler's own model: no task-level model pin, the agent's model left as it is", () => {
    // Flock: a routine with no model passes no modelChoice (model-tiers.ts routineModelOpts), so the turn falls
    // through to the agent's pinned model (model-resolution.ts: routine choice > agent pinned > agent tier).
    expect(manifest.agent.model).toBe("claude-sonnet-4-6");
    for (const t of [morning, evening]) {
      expect(t).not.toHaveProperty("model");
      expect(t.thinkingLevel).toBe("none");
    }
  });

  it("are valid as Flock's validator reads tasks", () => {
    for (const t of manifest.tasks) {
      expect(t.schedule.split(/\s+/)).toHaveLength(5);
      expect(typeof t.prompt).toBe("string");
      expect(typeof t.enabled).toBe("boolean");
      expect(() => new Intl.DateTimeFormat("en", { timeZone: t.timezone })).not.toThrow();
    }
  });
});

describe("sample brief answers (tests/brief-samples.json)", () => {
  const ymd = /^\d{4}-\d{2}-\d{2}$/;
  const hm = /^\d{2}:\d{2}$/;
  for (const s of samples) {
    it(`${s.name}: a well-formed brief answer per the contract`, () => {
      const p = s.payload;
      expect(["morning", "evening"]).toContain(s.kind);
      expect(p.day).toMatch(ymd);
      expect(typeof p.timezone).toBe("string");
      for (const k of ["events", "changed", "new", "todos_due"]) expect(Array.isArray(p[k])).toBe(true);
      for (const e of p.events) {
        expect(typeof e.id).toBe("string");
        expect(typeof e.title).toBe("string");
        if (e.start_time !== null) expect(e.start_time).toMatch(hm);
        if (e.end_time !== null) expect(e.end_time).toMatch(hm);
        expect(["event", "deadline"]).toContain(e.kind);
        expect(["active", "cancelled"]).toContain(e.status);
        expect(Array.isArray(e.sources)).toBe(true);
        expect(typeof e.todos.open).toBe("number");
        expect(e.todos.titles).toHaveLength(e.todos.open);
      }
      for (const c of p.changed) {
        expect(c.date).toMatch(ymd);
        expect(["cancelled", "moved"]).toContain(c.status);
        if (c.status === "moved") expect(c.was).toMatch(ymd);
      }
      for (const n of p.new) {
        expect(n.date).toMatch(ymd);
        expect(Array.isArray(n.sources)).toBe(true);
      }
      for (const t of p.todos_due) {
        expect(t.due).toMatch(ymd);
        if (s.kind === "evening") expect(t.due).toBe(p.day);
      }
      for (const g of s.groupTodos ?? []) {
        expect(typeof g.id).toBe("string");
        expect(typeof g.title).toBe("string");
        expect(typeof g.due).toBe("number");
        expect(typeof g.dueTimed).toBe("boolean");
      }
      const empty = ["events", "changed", "new", "todos_due"].every((k) => p[k].length === 0) && !(s.groupTodos ?? []).length;
      expect(!!s.expect.nothing).toBe(empty);
      if (!empty) expect(s.expect.mentions?.length).toBeGreaterThan(0);
    });
  }

  it("cover an empty day, a busy day, a cancelled PTM and a new import", () => {
    const names = samples.map((s) => s.name).join(" | ");
    for (const w of ["empty morning", "busy morning", "cancelled PTM", "new import", "group TODO"]) expect(names).toContain(w);
  });
});

const flockApp = process.env.FLOCK_APP_DIR;
const validatorPath = flockApp ? join(flockApp, "server/src/use-case-templates.ts") : "";
describe.skipIf(!flockApp || !existsSync(validatorPath))("Flock's template validator", () => {
  it("accepts the template as Flock loads it", async () => {
    const { validateUseCaseTemplate } = await import(validatorPath);
    const errors = validateUseCaseTemplate({
      ...manifest,
      id: manifest.slug,
      agent: { ...manifest.agent, claudeMd: read("SOUL.md"), examplePrompts: manifest.agent.examplePrompts ?? [] },
      tasks: manifest.tasks.map((t: any) => ({ ...t, deliverTo: t.deliverTo ?? null })),
    });
    expect(errors).toEqual([]);
  });
});
