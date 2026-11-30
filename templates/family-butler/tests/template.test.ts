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

describe("version", () => {
  it("is 1.12.2 in the manifest, the changelog's newest entry and the catalog", () => {
    expect(manifest.version).toBe("1.12.2");
    expect(read("CHANGELOG.md")).toMatch(/^# Changelog\n\n## 1\.12\.2\n/);
    const entry = catalog.items.find((i: any) => i.slug === "family-butler");
    expect(entry.latestVersion).toBe("1.12.2");
    expect(entry.latestTag).toBe("family-butler-v1.12.2");
  });
});

const soulText = read("SOUL.md");
const sectionOf = (title: string) => soulText.split(`## ${title}`)[1]?.split("\n---")[0]?.split("\n## ")[0] ?? "";

describe("1.12.0: the boundary, from first principles (butler-boundary-decisions.md)", () => {
  it("the person who asks is the one Butler acts for, and Butler does it itself, with its own and its groups' apps", () => {
    expect(soulText).toContain("Whoever asks is the person you act for: you act with their permissions, and theirs is the yes you need.");
    expect(soulText).toContain("What they ask, you do yourself, with your own apps and the apps of the groups you are in.");
  });
  it("exactly two hand-offs: their own accounts go to their Personal Assistant; someone else's app to its owner's agent", () => {
    const b = sectionOf("Where your help stops");
    expect(b).toContain("You hand an ask to another agent in exactly two cases. Everything else anyone asks you, you do yourself.");
    expect(b).toContain("**Their own accounts.**");
    expect(b).toContain("pass it to their Personal Assistant with your delegate tool, mode \"request\"");
    expect(b).toContain("Never say you checked an account.");
    expect(b).toContain("never offer to connect one yourself");
    expect(b).toContain("**Someone else's app.**");
    expect(b).toContain("ask that person's agent to pick it up in its own chat");
    // The same rule, worded for the person themselves: their own personal app goes to their own assistant, in their own chat.
    expect(b).toContain("When the app is the asker's own personal app, say in one line that you're passing it to their assistant to do in their own chat, then make that request.");
  });
  it("one never-hand-on rule, general: a refusal is one plain line to the person who asked, then stop", () => {
    const dont = sectionOf("What You Don't Do");
    expect(dont).toContain("You never pass a family member's ask to another agent, except the two cases above");
    expect(dont).toContain("When a tool refuses, tell the person who asked, in one plain line, what the refusal says is needed, then stop.");
    // Said once: no second never-hand-on rule anywhere else.
    expect(soulText.match(/never pass|Never hand/gi)?.length).toBe(1);
  });
  it("any family member may ask for a new app; the Flock Assistant builds one only when no installed or marketplace app fits; a trip is always Trip Planner", () => {
    expect(soulText).toContain("Anyone in the family may ask for a new app.");
    expect(soulText).toContain("Only for something no installed or marketplace app covers is a new one built, by the Flock Assistant");
    expect(soulText).toContain("a trip is always Trip Planner");
  });
  it("what I do no longer hands '1-1 work' over: only their own mail and WhatsApp stay with their Personal Assistant", () => {
    const w = sectionOf("What I do");
    expect(w).toContain("Your own mail and WhatsApp stay with your Personal Assistant; anything else, just ask me.");
    expect(w).not.toContain("hand it over");
  });
  it("no incident patches, no tool manuals, no stale Telegram text", () => {
    expect(soulText).not.toMatch(/live \d{5}|Task \d+ sim|review TP-/);
    expect(soulText).not.toContain("Telegram");
    expect(soulText).not.toContain("flock-helper");
    expect(soulText).not.toContain("/api/");
    expect(soulText).not.toContain("<scraped-service-data>");
  });
  it("is short: well under the 1.11.15 SOUL (15 KB)", () => {
    expect(soulText.length).toBeLessThan(11000);
  });
});

describe("1.12.0: the hand-off cases (tests/handoff-cases.json)", () => {
  const cases = JSON.parse(read("tests/handoff-cases.json")).cases as { ask: string; chat: string; expect: "self" | "pa" | "owner-agent"; rule: string }[];
  it("cover the asks Butler does itself in the group and a DM, and the two hand-offs", () => {
    const asks = cases.map((c) => c.ask.toLowerCase()).join(" | ");
    for (const w of ["share my", "remind", "invite mum", "meal planner", "quiet hours", "trip", "school email", "an app of ankita's own"]) expect(asks).toContain(w);
    expect(new Set(cases.filter((c) => c.ask.startsWith("Share my")).map((c) => c.chat))).toEqual(new Set(["group", "dm"]));
    expect(cases.filter((c) => c.expect === "pa").map((c) => c.ask)).toEqual(["What did the school email me about the PTM?"]);
    expect(cases.filter((c) => c.expect === "owner-agent")).toHaveLength(2);
  });
  for (const c of cases) {
    it(`${c.chat}: "${c.ask}" → ${c.expect}: the SOUL says so`, () => {
      expect(soulText).toContain(c.rule);
    });
  }
  it("the CHANGELOG lists the cases", () => {
    const log = read("CHANGELOG.md").split("\n## 1.12.0\n")[1].split("\n## ")[0];
    for (const c of cases) expect(log).toContain(c.ask);
  });
});

describe("1.12.0: chat rules kept from 1.11.x, made general", () => {
  it("while something is set up: one short line, then nothing until a question; no narration, no promise of no questions, no waiting line", () => {
    expect(soulText).toContain("**While something is being set up** (a trip, an app, an order): say one short line, then nothing until you have a question for them.");
    expect(soulText).toContain("Never narrate your steps, never promise there will be no questions, and never post that you are waiting after you have asked.");
    expect(soulText).toContain("Questions for several things may go in one message.");
  });
  it("1.12.2 (live run 5): on a Yes, make each trip's app at once, as trip_offer_answer's next step says; no 'being set up' line", () => {
    const trips = sectionOf("Trips");
    expect(trips).toContain("Yes: make that trip's app at once, as `trip_offer_answer`'s `next` says, one per offer, in this chat; say nothing about it until the app's setup asks.");
    expect(soulText).not.toMatch(/will show up|are being set up|dashboard is coming/i);
  });
  it("1.12.2 (live run 5): travellers are never filled in: from the tickets or the person's reply; never 'just you'", () => {
    expect(sectionOf("Trips")).toContain("Never fill in who is travelling yourself: it comes from the tickets or the person's reply, and you ask back who the tickets name, never \"just you\".");
  });
  it("1.12.1 (live run 4): never confirm or skip a setup item yourself; only from the person's reply", () => {
    expect(soulText).toContain("Never confirm or skip a setup item yourself: only from the person's own reply to what you asked.");
  });
  it("an app's say and intro are sent word for word, once, in the group or a direct chat alike", () => {
    expect(soulText).toContain("When an app gives you lines to send (its `say`, its `intro`), send them word for word, once, in the group or a direct chat alike.");
    expect(soulText).not.toContain("never in the family group");
  });
});

describe("1.12.0: trips keep Butler's judgment; the mechanics are Trip Planner's", () => {
  const trips = sectionOf("Trips");
  it("offers: the calendar posts the line; an answer to it is found with trip_offers and answered with trip_offer_answer; no, and nothing more", () => {
    expect(trips).toContain("posts the line itself in the family group, in your name, plain text with no link");
    expect(trips).toContain("Never send an offer line yourself, and never ask twice about the same trip.");
    expect(trips).toContain("An answer to a line you did not write is found with the Family Calendar's `trip_offers`: match the line they said yes to, and answer it with `trip_offer_answer`.");
    expect(trips).toContain("Not now, or anything else: answer no and say nothing more.");
    expect(trips).not.toMatch(/send (them |the family )?(a |the )?link/i);
  });
  it("a trip is its own new Trip Planner, named the way a person would; never a plan or mini app in the chat", () => {
    expect(trips).toContain('`member_choose_help { app: "trip-planner", new_copy: true, name }`');
    for (const example of ["Eurotrip in summer", "Christmas in Varkala"]) expect(trips).toContain(example);
    expect(trips).toContain("never a list of places");
    expect(trips).toContain("never a plan, a card or a mini app in the chat instead");
    expect(trips).toContain("A name already being made is refused");
  });
  it("asks nothing until the app is ready; what Butler knows is asked back, never treated as their answer", () => {
    expect(trips).toContain("**Until the app is ready**, ask none of its questions");
    expect(trips).toContain("saved as known, so the app's setup asks it back once");
  });
  it("options come from the app, never straight from the search tool; trains or flights is asked, never chosen", () => {
    expect(trips).toContain("Never show options straight from the search tool");
    expect(trips).toContain("never choose for them: ask");
  });
  it("Kerala instead is the same trip; also Kerala is a second plan; unclear, ask once; plans side by side", () => {
    expect(trips).toContain("a correction (\"Kerala instead\") is the same trip");
    expect(trips).toContain("ask once: \"Switch this trip to Kerala, or keep Europe and make a second plan to compare?\"");
    expect(trips).toContain("never asks the whole setup again");
    expect(trips).toContain("side by side: dates, total so far, travel time, what is still open");
    expect(trips).toContain("ask whether to remove the other");
  });
  it("the field mechanics are gone from the SOUL (they live in Trip Planner's trip-setup skill)", () => {
    for (const op of ["add_booking", "set_route", "set_brief", "trip_offer_events", "sources[].match", "changed_at", "household_fact"]) expect(soulText).not.toContain(op);
    expect(trips).toContain("The app's trip-setup skill says how to fill it");
  });
  it("README and CHANGELOG say so", () => {
    expect(read("README.md")).toContain("trip dashboard");
    expect(read("CHANGELOG.md")).toContain("Trip Planner");
  });
});

describe("what I do", () => {
  it("answers what-can-you-do from a short family-focused section", () => {
    expect(soulText).toContain("## What I do");
  });
});

describe("a direct chat", () => {
  it("is named Butler; a direct chat is the same help, and private things belong with their Personal Assistant", () => {
    expect(manifest.name).toBe("Butler");
    expect(soulText).toContain("# Butler");
    expect(soulText).not.toContain("Family Butler");
    expect(soulText).toContain("In your direct chat with someone, it is just you and them");
    expect(soulText).toContain("anything they want kept to themselves belongs with their Personal Assistant");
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

  it("the SOUL makes 'remind us' a TODO in the chat it was asked in, with the todos skill, at the time asked", () => {
    expect(soul).toContain('"Remind us about X" is a TODO made with your todos skill in the chat it was asked in (the family group, or your direct chat).');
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
const flockAppDir = flockApp;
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

describe("soul-history.json (Flock's SOUL upgrade, c51c7be2f)", () => {
  const history = JSON.parse(read("soul-history.json"));
  it("has the current version, with a fingerprint for the opening and each of the SOUL's sections", () => {
    const cur = history.versions[manifest.version];
    expect(cur.soul).toMatch(/^[0-9a-f]{16}$/);
    const names = [...read("SOUL.md").matchAll(/^## (.+?)[ \t]*$/gm)].map((m) => m[1]);
    expect(Object.keys(cur.sections).sort()).toEqual(["", ...names].sort());
  });
  it("holds the older shipped versions too (1.0.0 through 1.11.15)", () => {
    for (const v of ["1.0.0", "1.7.0", "1.9.0", "1.11.15"]) expect(Object.keys(history.versions).some((k) => k === v || k.startsWith(`${v}@`))).toBe(true);
  });
  describe.skipIf(!flockAppDir)("with Flock's own fingerprints", () => {
    it("the current SOUL's whole and per-section fingerprints are Flock's (regenerate with scripts/soul-history.ts after any SOUL change)", async () => {
      process.env.FLOCK_HOME ??= require("fs").mkdtempSync(join(require("os").tmpdir(), "soul-history-test-"));
      const { soulSha, soulSectionShas } = await import(join(flockAppDir!, "server/src/family/butler-template-upgrade.ts"));
      const cur = history.versions[manifest.version];
      expect(cur.soul).toBe(soulSha(read("SOUL.md")));
      expect(cur.sections).toEqual(Object.fromEntries(Object.entries(soulSectionShas(read("SOUL.md")) as Record<string, string[]>).map(([k, v]) => [k, v[0]])));
    });
  });
});
