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
  // Butler 1.12.0 moved the trip's field mechanics out of its SOUL: the trip-setup skill now holds how the agent fills the trip.
  describe("filling the trip from a calendar offer (moved from Butler's SOUL, 1.12.0)", () => {
    it("reads trip_offer_events, names the trip with set_trip_name (auto for a name made from place and month)", () => {
      expect(skill).toContain("`trip_offer_events` with the `offer_id`");
      expect(skill).toContain("`set_trip_name` with the same name, and `auto: true` when you made it from the trip's place and month");
      expect(skill).toContain("leave `auto` out for a name the family chose");
    });
    it("set_route: home to home, ending where the way home arrives, never a stop; a night train's night counts to the stop; everyone any booking names", () => {
      expect(skill).toContain("start = the family's home city, end = home, where the way home arrives");
      expect(skill).toContain("never a stop of its own");
      expect(skill).toContain("a night train's night counts to the stop");
      expect(skill).toContain("`travellers`: everyone any of the trip's bookings names");
      expect(skill).toContain("never one booking's list");
    });
    it("add_booking per booking, none cancelled: ref from the event's sources, changed_at the event's own, arrival day alone with no time", () => {
      expect(skill).toContain("one `add_booking` per booking (never one whose event is cancelled");
      expect(skill).toContain("its `ref` is the booking reference (the PNR, or a hotel's confirmation number) from the event's `sources[].match`, never the email's Message-ID or a flight or train number");
      expect(skill).toContain("its `changed_at` is the event's own `changed_at`");
      expect(skill).toContain("with no end_time, `arrive_on` the arrival day alone (YYYY-MM-DD), never a made-up time");
      expect(skill).toContain("each `add_booking`'s `travellers` are the names its own event lists");
      expect(skill).toContain("source `email`");
    });
    it("names and ages: household facts without known, memory only with known; ages kept with household_fact once who is confirmed", () => {
      expect(skill).toContain("from the household facts are saved without `known`");
      expect(skill).toContain("A name or age found only in your memory is saved with `known`");
      expect(skill).toContain('`household_fact` set (for example `children-ages`: "Agastya, 6 (Nov 2026)")');
    });
    it("another destination: a correction is set_brief with replace: true, then set_route; a second plan is a new copy filled as known", () => {
      expect(skill).toContain("`set_brief` with the new place and `replace: true`, then `set_route`; never a second app");
      expect(skill).toContain('`member_choose_help { app: "trip-planner", new_copy: true, name }`, filled from your memory, the household facts and the first plan as `known`');
    });
  });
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
    expect(skill).toContain("Never confirm or skip an item yourself");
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
    expect(skill).toContain("Staying with family or friends (\"we're at my brother's in Hyderabad\"): name the stop with `change_route { op: \"set_stay\", stop, stay: \"own\" }`; that stop gets no stay search and shows none. On a trip of one stop, `setup_skip { key: \"stay\" }` does the same.");
  });
  it("(run 4) the offer section shows add_booking's shape in one example line", () => {
    expect(skill).toContain('Example: `add_booking {kind: "flight", provider: "IndiGo", ref: "CY7L7M", travellers: ["Shiva", "Ankita"], source: "email", changed_at: "2026-11-30T07:33:56Z", legs: [{number: "6E 6404", from: "Bengaluru", to: "Hyderabad", depart_at: "2026-12-04T13:35", arrive_at: "2026-12-04T15:00"}]}`');
  });
  it("(run 4) add_booking's description opens with its shape; a refusal is for the agent to fix, never passed on", () => {
    const desc = app.agentInterface.operations.find((o: { name: string }) => o.name === "add_booking").description as string;
    expect(desc.startsWith("Import one booking: {kind:'flight'|'train'|'stay'|'other', provider, ref")).toBe(true);
    expect(desc).toContain("arrive_on?:'YYYY-MM-DD'");
    expect(desc).toContain("A refusal is a line for you: it names the field and shows the shape; fix the call and send it again, never pass it on.");
    expect(desc).not.toContain("send that word for word too");
  });
  it("(run 4) setup_confirm and setup_skip only on the person's own reply; where, when and who are never skipped", () => {
    const op = (n: string) => app.agentInterface.operations.find((o: { name: string }) => o.name === n).description as string;
    expect(op("setup_confirm")).toContain("Only on the person's own reply, in a turn their message started, after you asked it back: otherwise it is refused and the item stays known.");
    expect(op("setup_skip")).toContain("where, when and who are never skipped");
    expect(skill).toContain("Never confirm or skip an item yourself: only from the person's own reply to what you asked.");
  });
  it("(run 5) travellers are never filled in by the agent: they come from the tickets or the person's reply", () => {
    expect(skill).toContain("Never fill in travellers yourself: they come from the tickets (add_booking takes them from the ticket's event) or from the person's reply. Ask back who the tickets name; never \"just you\".");
  });
  it("(run 5 B) a way to travel said for one direction is that leg's: change_route set_mode", () => {
    expect(skill).toContain("A way to travel said for one direction (\"coming back by train\") is that leg's: `change_route { op: \"set_mode\", leg: \"back\", mode: \"train\" }`, never the trip's `travel_modes`.");
    const desc = app.agentInterface.operations.find((o: { name: string }) => o.name === "change_route").description;
    expect(desc).toContain('{op: \"set_mode\", leg: \"out\" | \"back\" | row id, mode: \"fly\" | \"train\" | \"bus\" | \"drive\" | \"ferry\"}');
  });
  // 0.10.11-beta.1 (Butler 1.13.0: its SOUL is personality only): the Trips lines the skill lacked move here from the SOUL.
  it("another destination: unclear is asked once; a second plan asks only what is new; plans side by side; pick one, ask about the other", () => {
    const s = skill.replace(/\s+/g, " ");
    expect(s).toContain('When it is unclear which, ask once: "Switch this trip to Kerala, or keep Europe and make a second plan to compare?"');
    expect(s).toContain("A second plan never asks the whole setup again: fill it from what you know, and ask only what is new for the new place.");
    expect(s).toContain("put the plans side by side: dates, total so far, travel time, what is still open");
    expect(s).toContain("When they pick one, ask whether to remove the other.");
  });
  it("a name already being made is refused: that trip's app is on its way, so no second one", () => {
    expect(skill.replace(/\s+/g, " ")).toContain("A name already being made is refused: that trip's app is on its way, so make no second one.");
  });
  it("(review I3) change_route declares set_stay", () => {
    const desc = app.agentInterface.operations.find((o: { name: string }) => o.name === "change_route").description;
    expect(desc).toContain('{op: \"set_stay\", stop, stay: \"own\" | \"book\"}');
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
