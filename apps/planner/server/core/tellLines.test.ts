import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { tellLines, UPDATE_PLAN_NEXT, UPDATE_PLAN_NEXT_AS_WRITTEN, UPDATE_PLAN_NEXT_THEN, UPDATE_PLAN_NEXT_THEN_AS_WRITTEN, WRITE_CHANGE } from "./routes";
import { ASSISTANT } from "./householdStore";

describe("tell's lines", () => {
  test("a line from: butler is the Butler's own note, whoever it names, kept beside Flock's chat (owner, 15 Dec)", () => {
    const lines = tellLines({ chat: [{ id: "a2", who: "Ravi", text: "track me again" }],
      lines: [{ who: "Ravi", from: "butler", text: "The numbers for Ravi look wrong to me" }] });
    expect(lines).toEqual([{ id: "a2", who: "Ravi", text: "track me again" }, { who: ASSISTANT, text: "The numbers for Ravi look wrong to me", note: true }]);
  });

  test("the read shows a Butler's note as context only and says never to save it", async () => {
    const { readPrompt } = await import("./read");
    const { emptyHousehold } = await import("./householdStore");
    const p = readPrompt({ household: emptyHousehold(), today: "2026-12-15", lines: [{ who: "Ravi", text: "yes" }, { who: ASSISTANT, text: "Numbers look off", note: true }], recent: [], planned: [], open: [] });
    expect(p.user).toContain("Butler's note (context only): Numbers look off");
    expect(p.system).toContain("A \"Butler's note\" line is the assistant's own concern, for context only: never save anything from it");
  });

  test("the Butler passes its own last message whole, choices included (live 17 t5)", async () => {
    const { READ_SYSTEM } = await import("./read");
    const m = JSON.parse(readFileSync(join(import.meta.dir, "../../flock.app.json"), "utf8"));
    const tell = m.agentInterface.operations.find((o: { name: string }) => o.name === "tell");
    const guide = readFileSync(join(import.meta.dir, "../../skills/planner/instructions.md"), "utf8").replace(/\s+/g, " ");
    expect(tell.description).toContain("your own last message before them too, whole and exactly as they saw it, any choices in it included, who: your name;");
    expect(tell.description).not.toContain("your own question before them too");
    expect(guide).toContain("Several messages in a row go in one call, with your own last message before them, whole and exactly as they saw it, any choices in it included (who: your name).");
    expect(READ_SYSTEM.replace(/\s+/g, " ")).not.toContain("A short reply to choices");
  });

  test("the Butler writes the whole change for update_plan; tell's plan_update only says one is needed, with none of its words (owner, 21 Dec)", () => {
    const m = JSON.parse(readFileSync(join(import.meta.dir, "../../flock.app.json"), "utf8"));
    const ops = m.agentInterface.operations as { name: string; description: string; use: string; input: { properties: Record<string, { description: string }> } }[];
    const tell = ops.find((o) => o.name === "tell")!, up = ops.find((o) => o.name === "update_plan")!;
    const guide = readFileSync(join(import.meta.dir, "../../skills/planner/instructions.md"), "utf8").replace(/\s+/g, " ");
    const setup = readFileSync(join(import.meta.dir, "../../skills/planner-setup/instructions.md"), "utf8").replace(/\s+/g, " ");
    const said = "who it is for, which meals, what it adds or what it replaces, in the family's words where you can";
    expect(up.description).toContain(`You write the whole change yourself, from what the family said and what you said just before: ${said}.`);
    expect(up.description).toContain("tell's plan_update only says a change is needed; it carries no words of it.");
    expect(up.use).toContain("with the whole change written by you");
    // Owner, 21 Dec (beta.24): a pick of a choice keeps the choice's own words; every day only when the choice says every day.
    expect(up.input.properties.change.description).toBe(`The whole change, written by you: ${said}. When they pick one of the choices you gave, it keeps that choice's own words (the dish, who, the meal, the days, what it replaces); when the choice says every day, the change says every day.`);
    expect(guide).toContain("is what the planner would change if the family allowed it, with code's numbers: nothing changes unless they ask, and a pick of one is written in update_plan's `change` in that choice's own words, every day only when the choice says every day;");
    // Fix round 31 (live 24 t5: the Butler passed no meals and only one of three named dinners changed): every meal the change
    // names, one per date and meal, and the planner changes only those; the planner no longer decides which meals change.
    expect(up.input.properties.meals.description).toBe("Every meal the change names, one entry per date and meal: the planner changes only these. None when the change names no meal.");
    expect(up.description).toContain("meals?: every meal the change names, one entry per date and meal, [{ date: YYYY-MM-DD, meal, want?, remove? }] (the planner changes only these; none when the change names no meal)");
    expect(up.description).not.toContain("the planner decides which meals change");
    expect(up.use).toContain("meals: every meal the change names, one entry per date and meal.");
    expect(tell.description).toContain("else only that the plan needs a change, with what update_plan needs from this message (needs, likes, kept, targets) and no words of the change (call update_plan next and write the whole change yourself");
    expect(m.agentInterface.instructions).toContain("tell answers plan_update: null, or that the plan must change; then call update_plan next in that turn, writing the whole change yourself: who, which meals, what it replaces, in their words;");
    expect(guide).toContain("`planner_tell` answers `plan_update`: null, or only that the plan needs a change (it carries no words of the change).");
    expect(guide).toContain(`Write the whole change yourself, from what the family said and what you said just before: ${said}; \`meals\`: every meal the change names, one entry per date and meal (the planner changes only these; none when it names no meal). Its \`needs\`, \`likes\`, \`kept\` and \`targets\` go as tell gave them.`);
    expect(setup).toContain("`planner_tell` answers `plan_update`: null, or only that the plan needs a change.");
    expect(WRITE_CHANGE).toBe("plan_update only says the plan needs a change: write the whole change yourself, from what the family said and what you said just before (who it is for, which meals, what it replaces or adds, in the family's words where you can), list each meal it names in `meals`, one entry per date and meal, and pass plan_update's own fields as they are");
    for (const next of [UPDATE_PLAN_NEXT, UPDATE_PLAN_NEXT_THEN, UPDATE_PLAN_NEXT_AS_WRITTEN, UPDATE_PLAN_NEXT_THEN_AS_WRITTEN]) expect(next).toStartWith(`Call planner_update_plan now (${WRITE_CHANGE})`);
    for (const text of [tell.description, up.description, up.use, up.input.properties.change.description, m.agentInterface.instructions, guide, setup, UPDATE_PLAN_NEXT]) {
      expect(text).not.toContain("exactly as it is");
      expect(text).not.toContain("every field");
      expect(text).not.toContain("hint");
    }
  });

  test("Flock's chat alone is read, its Butler lines as the assistant's", () => {
    const lines = tellLines({ chat: [{ id: "a1", who: "Butler", text: "What do you eat for lunch?" }, { id: "a2", who: "Ravi", text: "roti sabzi" }] });
    expect(lines).toEqual([{ id: "a1", who: ASSISTANT, text: "What do you eat for lunch?" }, { id: "a2", who: "Ravi", text: "roti sabzi" }]);
  });

  test("the Butler's lines follow the chat, a line already there kept once", () => {
    const lines = tellLines({
      chat: [{ id: "a2", who: "Ravi", text: "roti sabzi" }],
      lines: [{ id: "a2", text: "roti sabzi", who: "Ravi" }, { text: "roti sabzi", who: "Ravi" }, { text: "no dal at lunch", who: "Ravi" }],
    });
    expect(lines.map((l) => l.text)).toEqual(["roti sabzi", "no dal at lunch"]);
  });

  test("with Flock's chat, the Butler's own lines are left out: the chat is what was really sent (live 14 Dec)", () => {
    const lines = tellLines({
      butler: "Butler",
      chat: [{ id: "a1", who: "Butler", text: "On weekdays, who has lunch at home?" }, { id: "a2", who: "Arun", text: "only Arya and Sangeetha" }, { id: "a3", who: "Arun", text: "dinner all three of us" }],
      lines: [{ text: "Do they eat at home, carry a box, or eat out?", who: "Butler" }, { id: "a3", text: "dinner all three of us", who: "Arun" }],
    });
    expect(lines.map((l) => [l.who, l.text])).toEqual([[ASSISTANT, "On weekdays, who has lunch at home?"], ["Arun", "only Arya and Sangeetha"], ["Arun", "dinner all three of us"]]);
  });

  test("without Flock's chat, the Butler's own lines are kept as before", () => {
    expect(tellLines({ butler: "Butler", lines: [{ text: "Anything else?", who: "Butler" }, { text: "no", who: "Ravi" }] }).map((l) => l.who)).toEqual([ASSISTANT, "Ravi"]);
  });

  test("the Butler's own name marks its lines", () => {
    expect(tellLines({ butler: "Asha", lines: [{ text: "Anything else?", who: "asha" }] })[0].who).toBe(ASSISTANT);
  });

  test("a speaker's relation from Flock is kept on the line; a line without one has none", () => {
    const lines = tellLines({ lines: [{ id: "g1", text: "I'll have soup for dinner", who: "Viru", relation: " spouse " }, { text: "and rice", who: "Ekta" }] });
    expect(lines).toEqual([{ id: "g1", who: "Viru", text: "I'll have soup for dinner", relation: "spouse" }, { who: "Ekta", text: "and rice" }]);
  });

  test("the manifest lets Flock add a speaker's relation to tell's lines and chat", () => {
    const m = JSON.parse(readFileSync(join(import.meta.dir, "../../flock.app.json"), "utf8"));
    const tell = m.agentInterface.operations.find((o: { name: string }) => o.name === "tell");
    expect(tell.input.properties.lines.items.properties.relation.type).toBe("string");
    expect(tell.input.properties.chat.items.properties.relation.type).toBe("string");
    expect(tell.input.properties.lines.items.required).toEqual(["text"]);
  });

  test("the manifest lets Flock add chat to tell", () => {
    const m = JSON.parse(readFileSync(join(import.meta.dir, "../../flock.app.json"), "utf8"));
    const tell = m.agentInterface.operations.find((o: { name: string }) => o.name === "tell");
    expect(tell.input.properties.chat.type).toBe("array");
    expect(tell.input.required ?? []).not.toContain("lines");
  });
});
