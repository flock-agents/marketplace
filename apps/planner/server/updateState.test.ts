// The questions for the family kept once each (updateState.ts; spec 2026-11-29 "Confirms"): kept by key, a closed one never
// made again, asked when handed out, closed by the reply after it.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { getHouse } from "./family";
import { asksIn, asksOf, closeAsked, markAsked, openAsks, recordAsks } from "./updateState";

const BOX = { key: "box:agastya", text: "Does Agastya carry a box to school, and what goes in it?", kind: "box" as const };
const WHO = { key: "who:ekam", text: "Just to check: who is Ekam to you, and is that the right spelling?", kind: "who" as const };

describe("asks kept once", () => {
  it("reads a question kept as a plain string before keys as a fallback keyed by its words", () => {
    expect(asksIn(["Anything else?", { key: "who:x", text: "Who is X?", kind: "who" }, 3])).toEqual([
      { key: "fallback:anything else", text: "Anything else?", kind: "fallback" }, { key: "who:x", text: "Who is X?", kind: "who" }]);
  });

  it("a question made twice is kept once; marked asked, then closed by a reply after it; never made again", async () => {
    const k = await boot();
    getHouse(k.kit.db);
    recordAsks(k.kit.db, [BOX, WHO]);
    recordAsks(k.kit.db, [{ ...BOX, text: "Does Agastya carry a tiffin to school, and what goes in it?" }]);
    expect(asksOf(k.kit.db).map((a) => a.key)).toEqual(["box:agastya", "who:ekam"]);
    expect(asksOf(k.kit.db)[0].text).toContain("tiffin");
    markAsked(k.kit.db, ["box:agastya"], "2026-11-29T10:00:00.000Z");
    closeAsked(k.kit.db, "2026-11-29T10:05:00.000Z");
    expect(asksOf(k.kit.db).find((a) => a.key === "box:agastya")).toMatchObject({ asked_at: "2026-11-29T10:00:00.000Z", closed_at: "2026-11-29T10:05:00.000Z" });
    // Not asked yet: a reply leaves it open.
    expect(openAsks(k.kit.db).map((a) => a.key)).toEqual(["who:ekam"]);
    recordAsks(k.kit.db, [BOX]);
    expect(openAsks(k.kit.db).map((a) => a.key)).toEqual(["who:ekam"]);
  });

  it("a reader lets go of an open question it no longer finds, never one already asked", async () => {
    const k = await boot();
    getHouse(k.kit.db);
    recordAsks(k.kit.db, [BOX, WHO]);
    markAsked(k.kit.db, ["box:agastya"]);
    recordAsks(k.kit.db, [], { drop: (a) => a.kind === "who" || a.kind === "box" });
    expect(asksOf(k.kit.db).map((a) => a.key)).toEqual(["box:agastya"]);
  });
});
