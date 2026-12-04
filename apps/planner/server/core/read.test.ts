// The read's prompt and schema: the wording the live-run fixes hold (docs/2026-12-02-v5-live-run-fixes.md §1, §2, §4 to §6).
import { describe, expect, it } from "bun:test";
import { NEED_RULES, READ_SCHEMA, READ_SYSTEM, VERIFY_SYSTEM } from "./read";

describe("a person's id is their relation", () => {
  it("is the relation to the speaker when said or clear, else the name, and never renamed", () => {
    expect(READ_SYSTEM).toContain("A person node's id is their relation to whoever is speaking");
    expect(READ_SYSTEM).toContain('"my husband Rohan": id "husband"');
    expect(READ_SYSTEM).toContain("An id saved is never renamed.");
    expect(READ_SYSTEM).toContain("the node's name becomes that name; its id stays.");
  });
});

describe("the person speaking is a person", () => {
  it("their own meals put them in the tree (id self until named), never on the household", () => {
    expect(READ_SYSTEM).toContain('Whoever is speaking ("I", "me", "my lunch") is a person of their own as soon as they say something of their own meals');
    expect(READ_SYSTEM).toContain('else id "self" and name "Me"; their where and needs go on');
    expect(READ_SYSTEM).toContain("When they later give their name, the node's name becomes it; its id stays.");
  });
});

describe("plan_ok wording", () => {
  it("accepts the plan for now, with a question, and asks nothing of the family's words", () => {
    expect(READ_SYSTEM).toContain("looks good to go");
    expect(READ_SYSTEM).toContain("go with this for now");
    expect(READ_SYSTEM).toContain("we'll decide on Saturday");
  });
  it("has a plan_range with from and to", () => {
    const p = (READ_SCHEMA.properties as Record<string, { properties?: Record<string, unknown> }>).plan_range;
    expect(p.properties).toHaveProperty("from");
    expect(p.properties).toHaveProperty("to");
    expect(READ_SYSTEM).toContain('"plan_range"');
  });
  it("always answers plan_ok, so an approval is never left out", () => {
    expect((READ_SCHEMA as { required: string[] }).required).toContain("plan_ok");
  });
});

/** The "Feedback on the plan" paragraph, up to the next field of the household. */
const feedback = () => READ_SYSTEM.slice(READ_SYSTEM.indexOf("- Feedback on the plan:"), READ_SYSTEM.indexOf("- weights:"));

describe("need rules", () => {
  it("never saves a shopping fact as a need", () => {
    expect(NEED_RULES).toContain("how often something is bought");
    expect(NEED_RULES).toContain("running low");
    expect(NEED_RULES).toContain("order history");
    expect(NEED_RULES).toContain("Milk comes about every day");
  });
  it("a wish about a planned meal is a touch, a need only when the words say always or from now on", () => {
    expect(feedback()).toContain("phulka with paneer butter masala on Friday");
    expect(feedback()).toContain("touch only");
    expect(feedback()).toContain("always");
    expect(feedback()).toContain("from now on");
  });
  it("changes the need that is already there, never a second one beside it", () => {
    expect(feedback()).toContain("upsert that need's id");
    expect(feedback()).toContain("never a second need for the same people, meal and days");
  });
  it("asks one question on a clash, and saves neither part", () => {
    expect(feedback()).toContain("Saturday dinner is saved as phulka with matar masala. Should Saturday dinner be something different instead, from now on?");
    expect(feedback()).toContain("save neither part");
  });
  it("a line not about food changes nothing", () => {
    expect(READ_SYSTEM).toContain("class timetables");
    expect(READ_SYSTEM).toContain("(no changes, no touches, no question)");
    expect(READ_SYSTEM).toContain("A person's school, daycare, office or age still goes in their about; a school app, its address and class times");
  });
  it("the check never removes the family's words, only duplicates and shopping facts", () => {
    expect(VERIFY_SYSTEM).toContain("never remove what the family said");
    expect(VERIFY_SYSTEM).toContain("only when it duplicates another need or is a shopping fact");
  });
});
