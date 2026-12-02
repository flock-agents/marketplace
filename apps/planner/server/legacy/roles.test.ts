// Who decides the meals and who buys the groceries (roles.ts): pure reads of the update read's roles, and the words for them.
import { describe, expect, it } from "bun:test";
import { matchPeople, rolesOfRead, rolesSaid } from "./roles";

describe("roles", () => {
  it("names are matched to the planner's people, any capitals; a name of no one saved stays as said, once", () => {
    expect(matchPeople(["meera", "Ravi", "MEERA"], ["Meera", "Arjun"])).toEqual(["Meera", "Ravi"]);
  });

  it("a read gives only the roles it names; none is null", () => {
    expect(rolesOfRead({ decides: ["meera"], shops: [], quote: "I decide" }, ["Meera"])).toEqual({ decides: ["Meera"] });
    expect(rolesOfRead({ quote: "x" }, [])).toBeNull();
    expect(rolesOfRead(null, [])).toBeNull();
  });

  it("in plain words", () => {
    expect(rolesSaid({ decides: ["Meera"], shops: ["Arjun", "Ravi"] })).toBe("Meera decides the meals; Arjun and Ravi buy the groceries");
    expect(rolesSaid({ decides: [], shops: [] })).toBe("");
  });
});
