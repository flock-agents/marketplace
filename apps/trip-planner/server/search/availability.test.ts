// Owner 2026-11-30: "when providing train options, we need to always provide with the availability of tickets. Not just the
// time. It's not like flights where we can go ahead and book with just the time." Pure parts: reading a class's status, its
// tier for ranking, and the line the card, the agent and the group read.
import { describe, it, expect } from "bun:test";
import { parseAvailability, statusOf, availabilityTier, availabilityLine } from "./availability";

const NOW = new Date("2026-12-01T12:00:00Z");

describe("a class's status as the sites write it", () => {
  it("AVAILABLE-n, AVL n, RAC n, GNWL/WL n, REGRET and not bookable", () => {
    expect(statusOf("AVAILABLE-0042")).toEqual({ kind: "available", count: 42 });
    expect(statusOf("AVL 7")).toEqual({ kind: "available", count: 7 });
    expect(statusOf("RAC 5")).toEqual({ kind: "rac", count: 5 });
    expect(statusOf("GNWL 12/WL 8")).toEqual({ kind: "wl", count: 8 });
    expect(statusOf("WL 3")).toEqual({ kind: "wl", count: 3 });
    expect(statusOf("REGRET")).toEqual({ kind: "closed" });
    expect(statusOf("Not bookable")).toEqual({ kind: "closed" });
    expect(statusOf("??")).toEqual({ kind: "unknown" });
  });
  it("the compact IRCTC forms (review TP-3, TP-6): the count is the current one, after the slash", () => {
    expect(statusOf("GNWL12/WL8")).toEqual({ kind: "wl", count: 8 });
    expect(statusOf("RAC12")).toEqual({ kind: "rac", count: 12 });
    expect(statusOf("WL22")).toEqual({ kind: "wl", count: 22 });
    expect(statusOf("CNF")).toEqual({ kind: "available" });
    expect(statusOf("AVAILABLE-0042")).toEqual({ kind: "available", count: 42 });
    expect(statusOf("REGRET")).toEqual({ kind: "closed" });
    expect(statusOf("PQWL5")).toEqual({ kind: "wl", count: 5 });
    expect(statusOf("RLWL3")).toEqual({ kind: "wl", count: 3 });
    expect(statusOf("TQWL4")).toEqual({ kind: "wl", count: 4 });
    expect(statusOf("NOT AVAILABLE")).toEqual({ kind: "closed" });
    expect(statusOf("GNWL 25/WL 10")).toEqual({ kind: "wl", count: 10 });
  });
  it("parseAvailability keeps what it can read: class, status, count, fare, checked_at", () => {
    expect(parseAvailability([{ class: "3a", status: "AVAILABLE-42", fare: 1850, checked_at: "2026-12-01T10:00:00Z" }, { status: "WL 1" }, "x"])).toEqual([
      { class: "3A", status: "AVAILABLE-42", kind: "available", count: 42, fare: 1850, checked_at: "2026-12-01T10:00:00.000Z" },
    ]);
    expect(parseAvailability(undefined)).toBeNull();
  });
});

describe("ranking tier: confirmed seats first, REGRET last", () => {
  const av = (status: string) => parseAvailability([{ class: "3A", status, checked_at: NOW.toISOString() }]);
  it("available < RAC < not checked < waitlisted < closed; the best class counts", () => {
    expect(availabilityTier(av("AVAILABLE-4"))).toBe(0);
    expect(availabilityTier(av("RAC 2"))).toBe(1);
    expect(availabilityTier(null)).toBe(2);
    expect(availabilityTier([])).toBe(2);
    expect(availabilityTier(av("WL 30"))).toBe(3);
    expect(availabilityTier(av("REGRET"))).toBe(4);
    expect(availabilityTier(parseAvailability([{ class: "SL", status: "REGRET" }, { class: "3A", status: "AVAILABLE-1" }]))).toBe(0);
  });
});

describe("the availability line", () => {
  it('per class, with how long ago it was checked: "3A: Available 42 · 2A: WL 12 · checked 2h ago"', () => {
    const list = parseAvailability([{ class: "3A", status: "AVAILABLE-42", checked_at: "2026-12-01T10:00:00Z" }, { class: "2A", status: "GNWL 12", checked_at: "2026-12-01T10:00:00Z" }]);
    expect(availabilityLine(list, NOW)).toBe("3A: Available 42 · 2A: WL 12 · checked 2h ago");
  });
  it("older than a day: may have changed; REGRET and RAC as the family reads them", () => {
    const list = parseAvailability([{ class: "SL", status: "REGRET", checked_at: "2026-11-29T12:00:00Z" }, { class: "3A", status: "RAC 4", checked_at: "2026-11-29T12:00:00Z" }]);
    expect(availabilityLine(list, NOW)).toBe("SL: Regret · 3A: RAC 4 · checked 2d ago, may have changed");
  });
  it("checked under a minute ago reads \"checked just now\"", () => {
    expect(availabilityLine(parseAvailability([{ class: "3A", status: "WL 2", checked_at: "2026-12-01T11:59:40Z" }]), NOW)).toBe("3A: WL 2 · checked just now");
  });
  it("none: availability not checked; read but empty: could not be read", () => {
    expect(availabilityLine(null, NOW)).toBe("Availability not checked");
    expect(availabilityLine([], NOW)).toBe("Availability could not be read");
  });
});
