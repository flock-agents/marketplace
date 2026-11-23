import { describe, it, expect } from "bun:test";
import { scoreBrief, summarize } from "../evals/score";

const six = ["A One", "B Two", "C Three", "D Four", "E Five", "F Six"];

describe("search eval score", () => {
  it("a would-book in the top five is a hit", () => {
    expect(scoreBrief(six, ["C Three", "Z Missing"])).toEqual({ hit: true, found: 1 });
  });
  it("a would-book at sixth is a miss", () => {
    expect(scoreBrief(six, ["F Six"])).toEqual({ hit: false, found: 0 });
  });
  it("names match by dedupe key", () => {
    expect(scoreBrief(["The Tea Valley Resort", "Other"], ["Tea Valley"])).toEqual({ hit: true, found: 1 });
  });
  it("unlabelled briefs are skipped, not failed", () => {
    const r = summarize([
      { id: "a", label: { would_book: [], labelled_by: "TODO-owner", at: "" }, shown: six },
      { id: "b", label: { would_book: ["A One"], labelled_by: "owner", at: "2026-11-24" }, shown: six },
    ]);
    expect(r.lines).toEqual(["a  awaiting owner labels", "b  hit  1/1 in top 5", "hits 1/1 labelled"]);
    expect(r.labelled).toBe(1);
  });
  it("a labelled brief with no candidates is reported, not scored", () => {
    const r = summarize([{ id: "c", label: { would_book: ["A One"], labelled_by: "owner", at: "2026-11-24" }, shown: null }]);
    expect(r.lines).toEqual(["c  no candidates recorded", "hits 0/0 labelled"]);
  });
});
