// The setup as Flock's app contract reads it (stage app-contract.ts parseAppSetup / appSetupProblems / parseAppOffer): status
// and skill named, every named operation declared, the skill published with setup: true, and the offer line.
import { describe, it, expect } from "bun:test";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { OPERATION_NAMES } from "../agentOps";

const root = join(import.meta.dir, "..", "..");
const app = JSON.parse(readFileSync(join(root, "flock.app.json"), "utf8"));
const ops: string[] = app.agentInterface.operations.map((o: { name: string }) => o.name);

describe("the trip's setup in the manifest", () => {
  const setup = app.agentInterface.setup;
  it("declares status, the trip-setup skill, apply_setup as its read, and its tools", () => {
    expect(setup).toEqual({
      status: "status", skill: "trip-setup", read: "apply_setup",
      tools: ["status", "set_brief", "set_route", "set_trip_name", "add_booking", "setup_confirm", "setup_skip", "get_route", "row_dates", "find"],
    });
  });
  it("every operation it names is declared, and answered by the app", () => {
    for (const op of [setup.status, setup.read, ...setup.tools]) {
      expect(ops).toContain(op);
      expect(OPERATION_NAMES).toContain(op);
    }
  });
  it("publishes the skill with setup: true, and ships its instructions", () => {
    const skill = (app.publishedSkills ?? []).find((s: { id: string }) => s.id === "trip-setup");
    expect(skill).toMatchObject({ id: "trip-setup", setup: true });
    expect(skill.name).toBeString();
    expect(skill.description).toBeString();
    expect(existsSync(join(root, "skills", "trip-setup", "instructions.md"))).toBe(true);
  });
  it("declares its model tasks: rank (one call per search run, many in a burst) and setup (apply_setup), within Flock's caps", () => {
    expect(app.model).toEqual({ tasks: { rank: { perHour: 300, perDay: 1500 }, setup: { perHour: 60, perDay: 300 } } });
    for (const t of Object.values(app.model.tasks) as { perHour: number; perDay: number }[]) {
      expect(t.perHour).toBeLessThanOrEqual(1000);
      expect(t.perDay).toBeLessThanOrEqual(10000);
    }
  });
  it("offers \"Planning a family holiday\", third", () => {
    expect(app.agentInterface.offer).toEqual({ label: "Planning a family holiday", order: 3 });
  });
});

describe("a new trip is its own copy, made by Butler (spec §7.1)", () => {
  const texts: [string, string][] = [
    ["instructions", app.agentInterface.instructions],
    ...app.agentInterface.operations.map((o: { name: string; description: string }) => [`op ${o.name}`, o.description] as [string, string]),
    ...(app.agentInterface.intents ?? []).map((i: { name: string; instructions?: string; description?: string }) => [`intent ${i.name}`, `${i.description ?? ""} ${i.instructions ?? ""}`] as [string, string]),
    ["agent-guide.md", readFileSync(join(root, "server", "agent-guide.md"), "utf8")],
    ["ARCHITECTURE.md", readFileSync(join(root, "ARCHITECTURE.md"), "utf8")],
  ];
  it("no text sends the agent to the Flock Assistant", () => {
    for (const [where, text] of texts) expect([where, text.includes("Flock Assistant")]).toEqual([where, false]);
  });
  it("the instructions, set_brief and the guide name member_choose_help with new_copy", () => {
    const setBrief = app.agentInterface.operations.find((o: { name: string }) => o.name === "set_brief").description as string;
    const guide = readFileSync(join(root, "server", "agent-guide.md"), "utf8");
    for (const t of [app.agentInterface.instructions, setBrief, guide]) expect(t).toContain('member_choose_help { app: "trip-planner", new_copy: true, name }');
  });
});

describe("the trip-setup skill", () => {
  const skill = readFileSync(join(root, "skills", "trip-setup", "instructions.md"), "utf8");
  it("reads status again after saving what it knows, so a booked journey asks no from (Task 6 sim)", () => {
    // Live: Hyderabad (flight and train booked) was asked "Where will you leave from…?": the turn's focus was read
    // before the bookings went in.
    expect(skill).toContain("After saving what you know, call `status` again");
  });
  it("asks nothing while the app is being made: the setup focus asks each question once (Task 6 sim)", () => {
    // Live: before the copy was ready Butler asked "who's going, and where will you be leaving from?", then the setup
    // asked who back, and from was not needed on a booked trip.
    expect(skill).toContain("### While the app is being made");
    expect(skill).toContain("Ask none of its questions yet");
  });
  it("asks the spec's questions word for word, and their ask-back forms", () => {
    for (const q of [
      "Where would you like to go?",
      "When would you like to go, and for how many nights?",
      "Who's going? If children are coming, how old are they?",
      "Where will you leave from, and do you prefer flights or trains?",
      "What kind of place do you like (hotel, homestay, Airbnb, resort), and about how much a night?",
      "About how much per person for the flights?",
      "Anything you must have, like kid-friendly, a pool, breakfast or free cancellation? Anything you want to do there?",
      "Which sites do you usually book on? I'll look there first.",
      "Going to {{heard}}. Right?", "Going: {{heard}}. Anyone else?", "From {{heard}}. Right?", "{{heard}}, like last time?",
      "Up to {{heard}} each. Right?", "{{heard}}. Anything else?", "{{heard}}, as usual?",
    ]) expect(skill).toContain(q);
  });
  it("says how known and confirmed work, and what is never asked", () => {
    expect(skill).toContain("Save what the Family Calendar offer and your memory say with `known` naming those fields; what the person typed, save without `known`");
    expect(skill).toContain("One short message: ask-backs first, then open questions");
    expect(skill).toContain("A yes to the message confirms every ask-back in it (`setup_confirm`); a correction is saved again without `known`");
    expect(skill).toContain("Never confirm a known item yourself");
    expect(skill).toContain("No passport or visa question unless the trip is abroad");
    expect(skill).toContain("Never ask the trip's name");
  });
  it("rev 3: the app finds the trip's options itself; Butler calls find with ask for a row, never shows the search tool's options", () => {
    expect(skill).toContain("the app finds options for every leg and stay still to book by itself");
    expect(skill).toContain("call `find { row_id, ask }` with `ask` their\nown words");
    expect(skill).toContain("Never show options straight from\nFlock's search tool: that tool is for questions not about the trip's rows");
    expect(skill).not.toContain("add_candidates");
    expect(skill).not.toContain("act_now");
  });
  it("(live 35871, Hyderabad) staying with family or friends is the stay skipped: no stay is searched", () => {
    expect(skill).toContain("Staying with family or friends (\"we're at my brother's\"): `setup_skip { key: \"stay\" }`; no stay is searched or shown for a stop with no booking.");
  });
  it("(live 35871) the trip's setup is never handed to another agent", () => {
    expect(skill).toContain("Never hand this setup to the Personal Assistant or any other agent");
  });
  it("(f, live 35895; Flock 7a15ad144) the setup's end: say at once, then the intro once, in the group or a DM alike", () => {
    expect(skill).toContain("the save that closes it answers `say` and `intro`: send `say` at once, then `intro` right after it, word for word");
    expect(skill).toContain("in the family group or a person's own chat alike, and the intro only once");
    expect(skill).not.toContain("never in the family group");
  });
  it("(b, live 35895) the mix of trains and flights is the family's call: their answer is saved and found again", () => {
    expect(skill).toContain("Fly both ways, or go by train both ways?");
    expect(skill).toContain("save their answer with `set_brief { travel_modes }`, then `find` for the legs");
  });
});
