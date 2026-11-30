import { describe, it, expect } from "bun:test";
import { waitingWord, isWaiting, ANSWER_DEADLINE_MIN } from "../src/pages/wait";
import { ANSWER_DEADLINE_MIN as SERVER_DEADLINE_MIN } from "../server/route/deadline";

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
    expect(ANSWER_DEADLINE_MIN).toBe(SERVER_DEADLINE_MIN);
    expect(isWaiting(sent, null, at(599))).toBe(true);
    expect(isWaiting(sent, null, at(600))).toBe(false);
  });
  it("stops once answered, and never waits when nothing was sent", () => {
    expect(isWaiting(sent, "2026-11-29T10:01:00.000Z", at(60))).toBe(false);
    expect(isWaiting(null, null, at(0))).toBe(false);
  });
});

import { askKey, waitingFor } from "../src/pages/wait";
describe("waiting from the server's asks", () => {
  const asks = { "swap:a1": "2026-11-29T10:00:00.000Z", "ideas:s1:2026-12-01:10:00:12:00": "2026-11-29T10:00:00.000Z" };
  const at = (s: number) => new Date(Date.parse("2026-11-29T10:00:00.000Z") + s * 1000);
  it("a button waits when its own key is pending, only that one", () => {
    expect(waitingFor(asks, askKey.swap("a1"), at(5))).toBe(true);
    expect(waitingFor(asks, askKey.swap("a2"), at(5))).toBe(false);
    expect(waitingFor(asks, askKey.ideas("s1", { day: "2026-12-01", start: "10:00", end: "12:00" }), at(5))).toBe(true);
    expect(waitingFor(asks, askKey.more("r1"), at(5))).toBe(false);
  });
  it("lets go at the deadline, and with no asks", () => {
    expect(waitingFor(asks, "swap:a1", at(600))).toBe(false);
    expect(waitingFor(undefined, "swap:a1", at(0))).toBe(false);
  });
});
