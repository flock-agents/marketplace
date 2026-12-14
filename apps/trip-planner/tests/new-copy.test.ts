// The package's own texts, ARCHITECTURE.md included (it ships in the package, not in the built app): a new trip is its own copy,
// made by Butler (spec §7.1).
import { describe, it, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const root = join(import.meta.dir, "..");
const app = JSON.parse(readFileSync(join(root, "flock.app.json"), "utf8"));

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
