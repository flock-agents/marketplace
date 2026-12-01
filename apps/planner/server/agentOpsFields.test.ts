import { describe, expect, test } from "bun:test";
import { checkFields } from "./agentOps";

describe("an operation's fields", () => {
  test("tell takes the setup chat Flock adds, alone or with the Butler's lines", () => {
    expect(checkFields("tell", { chat: [{ id: "a1", who: "Ravi", text: "roti sabzi" }] })).toBeNull();
    expect(checkFields("tell", { chat: [{ id: "a1", who: "Ravi", text: "roti sabzi" }], lines: [{ text: "roti sabzi" }], butler: "Asha" })).toBeNull();
    expect(checkFields("tell", { lines: [{ text: "no dal at lunch" }] })).toBeNull();
  });

  test("a guessed field is still refused, with the fields the agent may send", () => {
    const r = checkFields("tell", { words: "no dal" });
    expect(r?.error).toContain("tell does not take words");
    expect(r?.error).toContain("Its fields: lines, butler.");
  });
});
