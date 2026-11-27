// Who a plan or a shopping list goes to (recipients.ts): the people usually home and whoever decides, cooks or shops; never a
// visitor or a guest. No model: make_plan runs with the testkit's NO_MODEL.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { recipients, sendTo, SEND_TO_LINE } from "./recipients";
import { saveCook } from "./profiles";
import { commit } from "./slotStore";
import { saveRoles } from "./roles";

const person = (name: string, o: { visitor?: boolean; gone?: boolean } = {}) => ({ name, active: o.gone ? 0 : 1, usually_home: o.visitor ? 0 : 1 });
const now = () => new Date(2026, 10, 28, 11, 0);

describe("recipients", () => {
  it("the people usually home, then the role holders, once each; a visitor only when they hold a role", () => {
    const family = [person("Asha"), person("Ravi"), person("Nani", { visitor: true }), person("Dadi", { visitor: true }), person("Old", { gone: true })];
    expect(recipients(family, [])).toEqual(["Asha", "Ravi"]);
    expect(recipients(family, ["asha", " Lakshmi ", "Dadi", "lakshmi", ""])).toEqual(["Asha", "Ravi", "Lakshmi", "Dadi"]);
  });

  it("reads the planner's own roles, the household's cooks and the saved cook; never Flock's mealsBy / groceriesBy", async () => {
    const k = await boot({ now });
    await k.op("set_person", { name: "Asha", group: "adult" });
    await k.op("set_person", { name: "Nani", group: "elder", usually_home: false });
    await k.op("set_person", { name: "Dadu", group: "elder", usually_home: false });
    await k.op("set_cook", { name: "Lakshmi", days: ["Mon"], arrival: "07:30" });
    const household = { "household.mealsBy": [{ person: "Dadu" }], "household.help": [{ role: "cook", name: "Meena" }, { role: "driver", name: "Raju" }] };
    expect(sendTo(k.kit.db, household)).toEqual(["Asha", "Meena", "Lakshmi"]);
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => saveRoles(tx, { decides: ["Asha"], shops: ["Nani"] }, "app", ch));
    expect(sendTo(k.kit.db, household)).toEqual(["Asha", "Nani", "Meena", "Lakshmi"]);
    expect(sendTo(k.kit.db, null)).toEqual(["Asha", "Nani", "Lakshmi"]);
  });

  it("a cook from the cooks list is sent to; an unnamed cook and a visitor are not", async () => {
    const k = await boot({ now });
    await k.op("set_person", { name: "Asha", group: "adult" });
    await k.op("set_person", { name: "Parents", home: "visits" });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      saveCook(tx, { name: null, visits: [{ days: ["Mon"], meals: ["Lunch"] }], makes: [], words: null }, "app", ch);
      saveCook(tx, { name: "Dadi", visits: [{ days: ["Sun"], meals: ["Lunch"] }], makes: [], words: null }, "app", ch);
    });
    expect(sendTo(k.kit.db, null)).toEqual(["Asha", "Dadi"]);
  });

  it("make_plan answers send_to with its message, and its instructions say to send only to them", async () => {
    const k = await boot({ now });
    await k.op("set_person", { name: "Asha", group: "adult" });
    await k.op("set_person", { name: "Nani", group: "elder", usually_home: false });
    await k.op("set_slot", { name: "Lunch", kind: "main", order: 30 });
    for (const name of ["Dal tadka", "Aloo gobi", "Bhindi sabzi"]) await k.op("add_dish", { name, slot: "Lunch" });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => saveRoles(tx, { shops: ["Ravi"] }, "app", ch));
    const r = await k.op("make_plan", { from: "2026-11-28", days: 2 });
    expect(r.ok).toBe(true);
    expect(r.send_to).toEqual(["Asha", "Ravi"]);
    expect(r.instructions).toContain(SEND_TO_LINE);
    const week = await k.op("make_plan", { week_start: "2026-11-30" });
    expect([week.ok, week.send_to]).toEqual([true, ["Asha", "Ravi"]]);
    expect(week.instructions).toContain(SEND_TO_LINE);
  });
});
