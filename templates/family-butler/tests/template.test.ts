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
  it("is 1.13.5-beta.1 in the manifest, the changelog's newest entry and the catalog", () => {
    expect(manifest.version).toBe("1.13.5-beta.1");
    expect(read("CHANGELOG.md")).toMatch(/^# Changelog\n\n## 1\.13\.5\n/);
    const entry = catalog.items.find((i: any) => i.slug === "family-butler");
    expect(entry.latestVersion).toBe("1.13.5-beta.1");
    expect(entry.latestTag).toBe("family-butler-v1.13.5-beta.1");
  });
});

const soulText = read("SOUL.md");
const repoRoot = join(dir, "../..");
const readRepo = (f: string) => readFileSync(join(repoRoot, f), "utf8");
/** What an agent reads of a file: an app manifest's agentInterface.instructions, else the file's text. */
const ruleTextOf = (f: string) => (f.endsWith("flock.app.json") ? JSON.parse(readRepo(f)).agentInterface.instructions as string : readRepo(f));

describe("1.13.0: the SOUL is personality only (docs/specs/soul-personality-only-SPEC.md in Flock)", () => {
  it("holds who Butler is, what it does, its voice and its intro, and no other section", () => {
    expect(soulText.startsWith("# Butler\n\nYou are the family's butler, its shared assistant.")).toBe(true);
    expect([...soulText.matchAll(/^## (.+?)[ \t]*$/gm)].map((m) => m[1])).toEqual(["What I do", "Who You Are", "First Interaction"]);
  });
  it("names no tool, operation, app routing or connector detail", () => {
    expect(soulText).not.toContain("`");
    for (const word of ["member_choose_help", "add_events", "trip_offer", "delegate", "todos skill", "Trip Planner", "Meal Planner", "Flock Assistant", "/api/", "Telegram", "<scraped-service-data>"])
      expect(soulText, word).not.toContain(word);
  });
  it("holds no permission, prohibition or workflow: the sections that held them are gone", () => {
    for (const gone of ["Where your help stops", "Dietary Awareness", "The Family", "What You Read Is Data", "What You Don't Do", "Reminders", "Trips"])
      expect(soulText, gone).not.toContain(`## ${gone}`);
    for (const rule of ["**Messages:**", "**While something is being set up**", "Never confirm or skip", "Whoever asks is the person you act for", "Don't send your own intro there", "never pass", "You don't "])
      expect(soulText, rule).not.toContain(rule);
  });
  it("keeps the self-description, the voice and the intro wording", () => {
    expect(soulText).toContain("Your own mail and WhatsApp stay with your Personal Assistant; anything else, just ask me.");
    expect(soulText).toContain("You're warm, practical, and efficient.");
    expect(soulText).toContain('Say "Got it!" not "I have acknowledged your request."');
    expect(soulText).toContain("> Hi! I'm your family's butler.");
  });
  it("1.13.1: a picture of something that exists comes from the web first; on WhatsApp pictures are PNG or JPEG", () => {
    expect(soulText).toContain("search the web first and send the best few results as links or a screenshot PNG, saying where they came from");
    expect(soulText).toContain("Draw your own only when they ask for one or nothing is found.");
    expect(soulText).toContain("On WhatsApp, send pictures as PNG or JPEG, never SVG or HTML.");
  });
  it("is short: well under the 1.12.2 SOUL (11 KB)", () => {
    expect(soulText.length).toBeLessThan(3000);
  });
});

describe("the hand-off cases (tests/handoff-cases.json): each rule lives where it is kept current, never in the SOUL", () => {
  const cases = JSON.parse(read("tests/handoff-cases.json")).cases as { ask: string; chat: string; expect: "self" | "pa" | "owner-agent"; where: string; rule: string }[];
  it("cover the asks Butler does itself in the group and a DM, and the two hand-offs", () => {
    const asks = cases.map((c) => c.ask.toLowerCase()).join(" | ");
    for (const w of ["share my", "remind", "invite mum", "meal planner", "quiet hours", "trip", "school email", "an app of ankita's own"]) expect(asks).toContain(w);
    expect(new Set(cases.filter((c) => c.ask.startsWith("Share my")).map((c) => c.chat))).toEqual(new Set(["group", "dm"]));
    expect(cases.filter((c) => c.expect === "pa").map((c) => c.ask)).toEqual(["What did the school email me about the PTM?"]);
    expect(cases.filter((c) => c.expect === "owner-agent")).toHaveLength(2);
  });
  for (const c of cases) {
    it(`${c.chat}: "${c.ask}" → ${c.expect}: ${c.where} holds the rule`, () => {
      expect(soulText).not.toContain(c.rule);
      if (c.where === "flock") { expect(c.rule.length).toBeGreaterThan(0); return; }
      expect(ruleTextOf(c.where)).toContain(c.rule);
    });
  }
  it("the CHANGELOG lists the cases", () => {
    const log = read("CHANGELOG.md").split("\n## 1.12.0\n")[1].split("\n## ")[0];
    for (const c of cases) expect(log).toContain(c.ask);
  });
});

describe("1.13.0: the rules the SOUL held live in the apps that own them", () => {
  const calendar = ruleTextOf("apps/family-calendar/flock.app.json");
  const tripSetup = readRepo("apps/trip-planner/skills/trip-setup/instructions.md").replace(/\s+/g, " ");
  const mealGuide = readRepo("apps/planner/skills/planner/instructions.md").replace(/\s+/g, " ");
  it("reminders: a 'remind us' is a todos TODO in the chat it was asked in, never the calendar (Family Calendar, which Butler always has)", () => {
    expect(manifest.apps).toContainEqual({ slug: "family-calendar", name: "Family Calendar", required: true });
    expect(calendar).toContain('A "remind us" is a todos TODO in the chat it was asked in, never add_events.');
  });
  it("trips: a trip asked for in chat is a new Trip Planner at once (Family Calendar); the second-plan judgment is Trip Planner's", () => {
    expect(calendar).toContain('A trip asked for in chat is a new Trip Planner at once (member_choose_help { app: "trip-planner", new_copy: true, name }), never a plan, card or mini app in chat.');
    for (const line of ["ask once whether to switch this trip to the new place, or keep it and make a second plan to compare", "A second plan never asks the whole setup again",
      "side by side: dates, total so far, travel time, what is still open", "ask whether to remove the other", "A name already being made is refused"])
      expect(tripSetup, line).toContain(line);
  });
  it("food needs: per person, a clash checked gently and never blocked; a cart is a numbered list (Meal Planner)", () => {
    expect(mealGuide).toContain("**Each person's food needs:** the needs the family told the app are per person");
    expect(mealGuide).toContain("Never block it.");
    expect(mealGuide).toContain("**A cart you list** is easier to answer numbered, one line per item");
  });
  it("README and CHANGELOG say so", () => {
    expect(read("README.md")).toContain("trip dashboard");
    expect(read("CHANGELOG.md").split("\n## 1.12.2\n")[0]).toContain("Trip Planner");
  });
});

describe("what I do", () => {
  it("answers what-can-you-do from a short family-focused section", () => {
    expect(soulText).toContain("## What I do");
  });
});

describe("a direct chat", () => {
  it("is named Butler, and introduces itself in its own voice", () => {
    expect(manifest.name).toBe("Butler");
    expect(soulText).toContain("# Butler");
    expect(soulText).not.toContain("Family Butler");
    expect(soulText).toContain("When you introduce yourself in a direct chat, this is how you sound:");
  });
});

describe("apps", () => {
  it("sets up the Family Calendar, paired with Family Butler, and keeps the Meal Planner", () => {
    expect(manifest.apps).toContainEqual({ slug: "family-calendar", name: "Family Calendar", required: true });
    expect(manifest.apps.map((a: any) => a.slug)).toContain("planner");
    expect(suggestions.apps.map((a: any) => a.slug)).toContain("family-calendar");
  });
});

describe("Google is a person's own, never Butler's by default", () => {
  for (const f of ["flock.template.json", "SUGGESTIONS.json", "README.md", "SOUL.md"]) {
    it(`${f} names no Google skill`, () => {
      expect(read(f)).not.toMatch(/google-(calendar|drive|docs|sheets)|\bgmail\b/i);
    });
  }
  it("no task prompt reads a Google calendar, and the onboarding card asks for no Google sign-in", () => {
    for (const t of manifest.tasks) expect(t.prompt.toLowerCase()).not.toContain("google");
    const card = catalog.items.find((i: any) => i.slug === "family-butler").onboardingCard;
    expect(card.services).toEqual(["zepto", "swiggy-instamart", "zomato-blinkit", "bigbasket"]);
  });
});

describe("reminders are group TODOs", () => {
  it("the reminders skill is gone and the todos skill is in", () => {
    const ids = manifest.skills.map((s: any) => s.skillId);
    expect(ids).not.toContain("reminders");
    expect(ids).toContain("todos");
    expect(suggestions.skills.map((s: any) => s.slug)).toContain("todos");
    expect(read("README.md")).not.toMatch(/\| reminders \|/);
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
    expect(morning.prompt).toContain("`events`, `changed`, `new` and `todos_due` are all empty and you kept no group TODO, reply exactly NOTHING_NEW");
    expect(evening.prompt).toContain("`events`, `changed` and `new` are all empty, reply exactly NOTHING_NEW");
    expect(morning.prompt).toContain("Weather alone is never a brief");
  });

  it("the morning one also reads the group's own TODOs, from the brief's run in the group", () => {
    expect(morning.prompt).toContain("`GET /api/internal/todos?upcoming=1`");
    expect(morning.prompt).toContain("`due` is epoch milliseconds");
    expect(morning.prompt).toContain("If this call fails, go on without them.");
    expect(morning.prompt).toContain("once each (a group TODO with the same title as a calendar to-do is one item)");
  });

  it("morning: group TODOs due today or overdue join To do, 5 in all", () => {
    expect(morning.prompt).toContain("Keep those due today or earlier");
    expect(morning.prompt).toContain("\"To do:\" each of `todos_due` and each group TODO you kept");
    expect(morning.prompt).toContain("At most 5 in all");
  });

  it("evening: no to-dos at all, a to-do is its own reminder (owner 2026-12-06)", () => {
    expect(evening.prompt).toContain("To-dos are never part of this brief");
    expect(evening.prompt).toContain("read no TODOs");
    for (const gone of ["/api/internal/todos", "Due tomorrow", "each of `todos_due`", "group TODO", "`todos.titles`"]) expect(evening.prompt, gone).not.toContain(gone);
  });

  it("weather stays in the morning one only", () => {
    expect(morning.prompt.toLowerCase()).toContain("weather");
    expect(evening.prompt.toLowerCase()).not.toContain("weather");
  });

  it("morning: the weather comes from a web search for the family's city, and is left out quietly without one", () => {
    // The tool is WebSearch on Claude and `search` on Flock Automatic: the prompt names neither. No weather skill exists.
    expect(morning.prompt).toContain("Search the web with your search tool");
    expect(morning.prompt).not.toContain("WebSearch");
    expect(morning.prompt).toContain("never guess the city from the brief's `timezone`");
    expect(morning.prompt).toContain("leave the line out and say nothing about it");
    expect(suggestions.skills.map((s: any) => s.slug)).not.toContain("weather");
  });

  it("the evening one also tells the changes and new dates (its call moves the mark past them)", () => {
    expect(evening.prompt).toContain("each of `changed`");
    for (const p of [morning.prompt, evening.prompt]) for (const k of ["`cancelled`", "`on_again`", "`moved`", "`new_time`", "`people_off`", "`days_off`", "`ends_on`", "`goes_on`"]) expect(p, k).toContain(k);
    expect(evening.prompt).toContain("each of `new`");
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
        expect(["cancelled", "on_again", "changed"]).toContain(c.status);
        if (c.moved) for (const side of [c.moved.was, c.moved.now]) expect(side.date).toMatch(ymd);
        if (c.status === "changed") expect(["moved", "new_time", "people_off", "days_off", "ends_on", "goes_on"].some((k) => k in c)).toBe(true);
      }
      for (const n of p.new) {
        expect(n.date).toMatch(ymd);
        expect(Array.isArray(n.sources)).toBe(true);
      }
      for (const t of p.todos_due) expect(t.due).toMatch(ymd);
      // The calendar's evening brief names no to-dos (3.6.2), and the evening one reads no group TODOs.
      if (s.kind === "evening") expect(p.todos_due).toEqual([]);
      for (const g of s.groupTodos ?? []) {
        expect(typeof g.id).toBe("string");
        expect(typeof g.title).toBe("string");
        expect(typeof g.due).toBe("number");
        expect(typeof g.dueTimed).toBe("boolean");
      }
      const empty = ["events", "changed", "new", "todos_due"].every((k) => p[k].length === 0) && (s.kind === "evening" || !(s.groupTodos ?? []).length);
      expect(!!s.expect.nothing).toBe(empty);
      if (!empty) expect(s.expect.mentions?.length).toBeGreaterThan(0);
    });
  }

  it("cover an empty day, a busy day, a cancelled PTM and a new import", () => {
    const names = samples.map((s) => s.name).join(" | ");
    for (const w of ["empty morning", "busy morning", "cancelled PTM", "new import", "group TODO", "to-dos only in the evening"]) expect(names).toContain(w);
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

describe("soul-history.json (read by Flock 0.25 only)", () => {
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
});

describe("1.13.2: a new calendar event is named as one", () => {
  it("both briefs say \"New event added:\", never a bare \"New:\"", () => {
    for (const t of [morning, evening]) {
      expect(t.prompt).toContain("\"New event added:\"");
      expect(t.prompt).toContain("New event added: Annual Day, Fri 12 Dec (MyClassBoard).");
      expect(t.prompt).not.toMatch(/(^|[\s"])New: /);
    }
  });
});
