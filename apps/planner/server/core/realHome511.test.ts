// The owner-family eval home on v5-11 (fixtures/owner-v5-11-home.json, the household as its read saved it). There, a blanket
// "low oil, high protein: plain phulka or chapati" need held at every meal and "extra ghee on her chapati" at breakfasts with no
// chapati. The check's corrections (split, dish-conditional, the duplicate cook visit gone) apply through the read's own edit path.
// (The plan scorer's per-plate questions this file also pinned went with the scorer, 5.8.0-beta.9.)
import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { applyChanges, type Changes } from "./edits";
import { DEFAULT_BARS, DEFAULT_WEIGHTS, type Household } from "./types";

const HOME = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "owner-v5-11-home.json"), "utf8")) as Pick<Household, "tree" | "routine">;
const V511: Household = { ...HOME, weights: { ...DEFAULT_WEIGHTS }, bars: { ...DEFAULT_BARS } };

const ROTI = ["roti", "chapati", "phulka", "paratha"];
/** What the read's check returns for this home under the v5-12 rules (faked here: the real-model run is still to do). */
const CORRECTIONS: Changes = {
  needs: {
    remove: ["low-oil-high-protein-plain-phulka-or-chapati-sabzi-with-less-oil", "low-oil-high-protein-plain-phulka-or-chapati-sabzi-with-less-oil-2", "eats-whatever-the-family-eats-extra-ghee-on-her-chapati"],
    upsert: [
      ...["yogesh", "kritika"].flatMap((node) => [
        { node, text: "less oil in the sabzis on their plate", hard: false, scope: "plate" as const },
        { node, text: "plain wheat phulka or chapati when roti is served", hard: false, scope: "plate" as const, when: ROTI },
        { node, text: "some protein at lunch and dinner, from the family's usual foods (dal, paneer, curd, eggs)", meals: ["Lunch", "Dinner"], hard: false, scope: "plate" as const },
      ]),
      { node: "evani", text: "when there is roti or chapati, add ghee to hers", hard: false, scope: "plate", when: ["roti", "chapati", "phulka"] },
    ],
  },
  routine: { cooks: { remove: ["the-cook-06-00"] } },
};
const FIXED = applyChanges(V511, CORRECTIONS, "2026-12-01");

describe("the v5-11 owner home", () => {
  it("the check's corrections split the blanket needs, make the dish ones conditional and drop the duplicate cook visit", () => {
    const yogesh = FIXED.tree.find((n) => n.id === "yogesh")!.needs;
    expect(yogesh.map((x) => x.text)).toEqual(["less oil in the sabzis on their plate", "plain wheat phulka or chapati when roti is served",
      "some protein at lunch and dinner, from the family's usual foods (dal, paneer, curd, eggs)"]);
    expect(yogesh[1].when).toEqual(ROTI);
    expect(FIXED.tree.find((n) => n.id === "evani")!.needs.map((x) => [x.text, x.when])).toEqual([["when there is roti or chapati, add ghee to hers", ["roti", "chapati", "phulka"]]]);
    expect(FIXED.routine.cooks.map((c) => c.id)).toEqual(["the-cook-06-00-2", "the-cook-17-00"]);
  });
});
