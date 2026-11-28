import { describe, it, expect } from "bun:test";
import { waitingWord, isWaiting, ANSWER_DEADLINE_MIN } from "../src/pages/wait";

describe("waitingWord", () => {
  it("has the owner's word for each of the six buttons", () => {
    expect(waitingWord("ideas")).toBe("Finding ideas…");
    expect(waitingWord("find")).toBe("Finding options…");
    expect(waitingWord("stays")).toBe("Finding stays…");
    expect(waitingWord("more")).toBe("Finding more…");
    expect(waitingWord("swap")).toBe("Swapping…");
    expect(waitingWord("book")).toBe("Booking…");
  });
});

describe("isWaiting", () => {
  const sent = "2026-11-29T10:00:00.000Z";
  const at = (s: number) => new Date(Date.parse(sent) + s * 1000);
  it("waits until the deadline", () => {
    expect(ANSWER_DEADLINE_MIN).toBe(10);
    expect(isWaiting(sent, null, at(599))).toBe(true);
    expect(isWaiting(sent, null, at(600))).toBe(false);
  });
  it("stops once answered, and never waits when nothing was sent", () => {
    expect(isWaiting(sent, "2026-11-29T10:01:00.000Z", at(60))).toBe(false);
    expect(isWaiting(null, null, at(0))).toBe(false);
  });
});
