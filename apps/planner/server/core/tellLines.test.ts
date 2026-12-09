import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { tellLines } from "./routes";
import { ASSISTANT } from "./householdStore";

describe("tell's lines", () => {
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
