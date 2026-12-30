import { describe, it, expect } from "bun:test";
import type { RouteMode, RouteRow } from "./types";
import { consequences, optionChips, optionChipKinds, type Booked, type Consequence } from "./deps";

// Dates are in 2024 so the weekdays read as in the plan (Sun 3 Nov, Mon 4 Nov, Wed 6 Nov).
const START = "2024-10-28";
const END = "2024-11-10";
let seq = 0;
const r = (o: Partial<RouteRow> & Pick<RouteRow, "id" | "type">): RouteRow => ({
  seq: ++seq, place: null, nights: null, depart_at: null, arrive_at: null, mode: null,
  status: "todo", chosen_id: null, booking_id: null, ...o,
});
// Budapest 28-31 Oct, Prague 31 Oct-3 Nov, Amsterdam 3-6 Nov, Paris 6-9 Nov.
const europe = (patch: Record<string, Partial<RouteRow>> = {}): RouteRow[] => {
  seq = 0;
  return [
    r({ id: "start", type: "start", place: "Home", depart_at: START }),
    r({ id: "l0", type: "leg", mode: "fly", ...patch.l0 }),
    r({ id: "bud", type: "stop", place: "Budapest", nights: 3, ...patch.bud }),
    r({ id: "l1", type: "leg", mode: "train", ...patch.l1 }),
    r({ id: "prg", type: "stop", place: "Prague", nights: 3, ...patch.prg }),
    r({ id: "l2", type: "leg", mode: "train", ...patch.l2 }),
    r({ id: "ams", type: "stop", place: "Amsterdam", nights: 3, booking_id: "b-canal", ...patch.ams }),
    r({ id: "l3", type: "leg", mode: "train", depart_at: "2024-11-06T11:15", arrive_at: "2024-11-06T14:35", booking_id: "b-eurostar", status: "done", ...patch.l3 }),
    r({ id: "par", type: "stop", place: "Paris", nights: 3, ...patch.par }),
    r({ id: "l4", type: "leg", mode: "fly", ...patch.l4 }),
    r({ id: "end", type: "end", place: "Home" }),
  ];
};

const canal: Booked = { id: "b-canal", kind: "stay", rowId: "ams", from: "2024-11-03T14:00", to: "2024-11-06T11:00", place: "Amsterdam", label: "Canal House" };
const eurostar: Booked = { id: "b-eurostar", kind: "leg", rowId: "l3", from: "2024-11-06T11:15", to: "2024-11-06T14:35", place: "Amsterdam Centraal", label: "Eurostar" };
const rijks: Booked = { id: "b-rijks", kind: "activity", rowId: "ams", from: "2024-11-04T09:00", to: "2024-11-04T12:00", place: "Amsterdam", label: "Rijksmuseum" };
const booked = [eurostar, rijks, canal];

const opt = (depart_at: string, arrive_at: string, mode: RouteMode = "train", from_place = "", to_place = "") =>
  ({ depart_at, arrive_at, from_place, to_place, mode });
const clashes = (cs: Consequence[]) => cs.filter((c): c is Extract<Consequence, { kind: "clash" }> => c.kind === "clash");
const nights = (cs: Consequence[]) =>
  cs.filter((c) => c.kind === "nights").map((c) => c.kind === "nights" && { stopId: c.stopId, delta: c.delta });

describe("consequences", () => {
  it("a booked evening that ends past midnight clashes with leaving during it, after midnight too; not once it is over", () => {
    const show: Booked = { id: "b-show", kind: "activity", rowId: "ams", from: "2024-11-05T22:00", to: "2024-11-06T00:30", place: "Amsterdam", label: "Late show" };
    const leaving = (at: string) => clashes(consequences(europe(), [show], { legId: "l3", option: opt(at, "2024-11-06T09:00", "train", "Amsterdam", "London") }, END)).map((c) => c.booked.id);
    expect(leaving("2024-11-05T23:00")).toEqual(["b-show"]);
    expect(leaving("2024-11-06T00:15")).toEqual(["b-show"]);
    expect(leaving("2024-11-06T01:00")).toEqual([]);
  });
  it("a Budapest→Prague option on 1 Nov only moves Budapest and Prague nights; no clash with Amsterdam bookings", () => {
    const cs = consequences(europe(), booked, { legId: "l1", option: opt("2024-11-01T09:00", "2024-11-01T13:00", "train", "Budapest", "Prague") }, END);
    expect(nights(cs)).toEqual([{ stopId: "bud", delta: 1 }, { stopId: "prg", delta: -1 }]);
    expect(cs.every((c) => c.kind === "nights")).toBe(true);
  });

  it("a Prague→Amsterdam option arriving 4 Nov clashes with Canal House (booked from 3 Nov): why 'stay_dates', say 'Canal House is booked from Sun 3 Nov'", () => {
    const cs = consequences(europe(), booked, { legId: "l2", option: opt("2024-11-04T06:00", "2024-11-04T08:00") }, END);
    expect(nights(cs)).toEqual([{ stopId: "prg", delta: 1 }, { stopId: "ams", delta: -1 }]);
    const c = clashes(cs);
    expect(c.map((x) => [x.booked.id, x.why, x.say])).toEqual([["b-canal", "stay_dates", "Canal House is booked from Sun 3 Nov"]]);
  });

  it("the same option also clashes with the Rijksmuseum on Mon 4 Nov 09:00 if it arrives after 09:00: why 'day_gone' or 'overlaps_arrival'", () => {
    const cs = consequences(europe(), booked, { legId: "l2", option: opt("2024-11-04T08:00", "2024-11-04T16:00") }, END);
    const c = clashes(cs);
    expect(c.map((x) => x.booked.id)).toEqual(["b-canal", "b-rijks"]);
    expect(["day_gone", "overlaps_arrival"]).toContain(c[1].why);
    expect(c[1].say).toBe("Rijksmuseum is booked Mon 4 Nov 09:00");
  });

  it("an option arriving the day after the Rijksmuseum visit takes its day away", () => {
    const cs = consequences(europe(), booked, { legId: "l2", option: opt("2024-11-05T08:00", "2024-11-05T12:00") }, END);
    const rk = clashes(cs).find((x) => x.booked.id === "b-rijks");
    expect(rk?.why).toBe("day_gone");
    expect(rk?.say).toBe("Rijksmuseum is booked Mon 4 Nov 09:00");
  });

  it("leaving a stay earlier than its booked check-out clashes with the stay's end date", () => {
    const rows = europe({ l3: { depart_at: null, arrive_at: null, booking_id: null, status: "todo" } });
    const cs = consequences(rows, [canal], { legId: "l3", option: opt("2024-11-05T10:00", "2024-11-05T13:20") }, END);
    expect(clashes(cs).map((x) => [x.why, x.say])).toEqual([["stay_dates", "Canal House is booked until Wed 6 Nov"]]);
  });

  it("arriving at a booked stay at 23:30 on its check-in day is a late_arrival warning, not a clash", () => {
    const cs = consequences(europe(), [canal], { legId: "l2", option: opt("2024-11-03T18:00", "2024-11-03T23:30") }, END);
    expect(clashes(cs)).toEqual([]);
    expect(cs.filter((c) => c.kind === "warning")).toEqual([
      { kind: "warning", why: "late_arrival", say: "Arriving after 22:00 at Canal House on Sun 3 Nov" },
    ]);
    expect(optionChips(cs).at(-1)).toBe("Arriving after 22:00 at Canal House on Sun 3 Nov");
  });

  it("warnings come after clashes in the chips", () => {
    const cs = consequences(europe(), [canal, eurostar], { legId: "l2", option: opt("2024-11-06T18:00", "2024-11-06T23:30") }, END);
    expect(optionChips(cs).slice(1)).toEqual(["Canal House is booked from Sun 3 Nov", "Eurostar is booked Wed 6 Nov 11:15"]);
    const late = consequences(europe(), [canal, eurostar], { legId: "l2", option: opt("2024-11-03T18:00", "2024-11-03T23:30") }, END);
    expect(optionChips(late).slice(1)).toEqual(["Arriving after 22:00 at Canal House on Sun 3 Nov"]);
  });

  it("an unlinked booked stay in Amsterdam is still caught, by place", () => {
    const unlinked = { ...canal, rowId: null };
    const cs = consequences(europe({ ams: { booking_id: null } }), [unlinked], { legId: "l2", option: opt("2024-11-04T06:00", "2024-11-04T08:00") }, END);
    expect(clashes(cs).map((x) => [x.why, x.say])).toEqual([["stay_dates", "Canal House is booked from Sun 3 Nov"]]);
  });

  it("an unlinked booked stay with no matching place is matched by its dates", () => {
    const unlinked = { ...canal, rowId: null, place: "Jordaan" };
    const cs = consequences(europe({ ams: { booking_id: null } }), [unlinked], { legId: "l2", option: opt("2024-11-04T06:00", "2024-11-04T08:00") }, END);
    expect(clashes(cs).map((x) => x.why)).toEqual(["stay_dates"]);
  });

  it("an unlinked booked stay in a city the leg does not touch is left alone", () => {
    const unlinked = { ...canal, rowId: null };
    const cs = consequences(europe({ ams: { booking_id: null } }), [unlinked], { legId: "l1", option: opt("2024-11-01T09:00", "2024-11-01T13:00") }, END);
    expect(clashes(cs)).toEqual([]);
  });

  it("an Amsterdam→Paris option leaving 6 Nov 10:30 from Centraal, for the leg the Eurostar 11:15 is booked on, replaces the booked Eurostar", () => {
    const cs = consequences(europe(), booked, { legId: "l3", option: opt("2024-11-06T10:30", "2024-11-06T15:50", "train", "Amsterdam Centraal", "Paris Nord") }, END);
    expect(clashes(cs).map((x) => [x.booked.id, x.why, x.say])).toEqual([["b-eurostar", "replaces_booked", "Replaces the booked Eurostar (Wed 6 Nov 11:15)"]]);
  });

  it("the booked option itself clashes with nothing", () => {
    const cs = consequences(europe(), booked, { legId: "l3", option: opt(eurostar.from, eurostar.to) }, END);
    expect(clashes(cs)).toEqual([]);
  });

  it("an option into Amsterdam arriving after the booked Eurostar left is a missed connection", () => {
    const cs = consequences(europe(), [eurostar], { legId: "l2", option: opt("2024-11-06T09:00", "2024-11-06T15:00") }, END);
    expect(clashes(cs).map((x) => [x.booked.id, x.why])).toEqual([["b-eurostar", "missed_connection"]]);
  });

  describe("minimum connections", () => {
    const hub = (secondMode: RouteRow["mode"]) => {
      seq = 0;
      return [
        r({ id: "start", type: "start", place: "Home", depart_at: START }),
        r({ id: "a", type: "leg", mode: "fly" }),
        r({ id: "fra", type: "stop", place: "Frankfurt", nights: 0 }),
        r({ id: "b", type: "leg", mode: secondMode, depart_at: "2024-10-28T12:00", arrive_at: "2024-10-28T13:30", booking_id: "b-on" }),
        r({ id: "bud", type: "stop", place: "Budapest", nights: 3 }),
        r({ id: "c", type: "leg", mode: "fly" }),
        r({ id: "end", type: "end", place: "Home" }),
      ];
    };
    const onward: Booked = { id: "b-on", kind: "leg", rowId: "b", from: "2024-10-28T12:00", to: "2024-10-28T13:30", place: "Frankfurt", label: "LH 1340" };

    it("a flight landing 1h before a booked onward flight is 'short_connection' (needs 2 h)", () => {
      const cs = consequences(hub("fly"), [onward], { legId: "a", option: opt("2024-10-28T08:00", "2024-10-28T11:00", "fly") }, END);
      expect(clashes(cs).map((x) => [x.why, x.say])).toEqual([["short_connection", "LH 1340 is booked Mon 28 Oct 12:00"]]);
    });
    it("a flight landing 2h before a booked onward flight is fine", () => {
      const cs = consequences(hub("fly"), [onward], { legId: "a", option: opt("2024-10-28T07:00", "2024-10-28T10:00", "fly") }, END);
      expect(clashes(cs)).toEqual([]);
    });
    it("the option's mode counts, not the unchosen leg's row", () => {
      const rows = hub("fly").map((x) => (x.id === "a" ? { ...x, mode: "train" as const } : x));
      // A flight option landing 1h before a booked onward flight: short (needs 2 h).
      const short = consequences(rows, [onward], { legId: "a", option: opt("2024-10-28T08:00", "2024-10-28T11:00", "fly") }, END);
      expect(clashes(short).map((x) => x.why)).toEqual(["short_connection"]);
      // 2h30 is enough flight to flight, though the row's train would have needed 3 h.
      const fine = consequences(rows, [onward], { legId: "a", option: opt("2024-10-28T08:00", "2024-10-28T09:30", "fly") }, END);
      expect(clashes(fine)).toEqual([]);
      // A train option onto a booked train needs 30 min, though the row says fly.
      const flyRow = hub("train");
      const train = consequences(flyRow, [onward], { legId: "a", option: opt("2024-10-28T08:00", "2024-10-28T11:00", "train") }, END);
      expect(clashes(train)).toEqual([]);
    });
    it("a booked flight with no row uses its own mode", () => {
      const rows = hub("train").map((x) =>
        x.id === "a" ? { ...x, mode: "train" as const } : x.id === "b" ? { ...x, booking_id: null, depart_at: null, arrive_at: null } : x);
      const loose: Booked = { ...onward, id: "b-loose", rowId: null, mode: "fly" };
      // A train landing 1h30 before a flight needs 3 h.
      const cs = consequences(rows, [loose], { legId: "a", option: opt("2024-10-28T08:00", "2024-10-28T10:30", "train") }, END);
      expect(clashes(cs).map((x) => [x.why, x.say])).toEqual([["short_connection", "LH 1340 is booked Mon 28 Oct 12:00"]]);
      // With no mode and no row, it counts as non-flight: 30 min.
      const noMode = consequences(rows, [{ ...loose, mode: undefined }], { legId: "a", option: opt("2024-10-28T08:00", "2024-10-28T10:30", "train") }, END);
      expect(clashes(noMode)).toEqual([]);
    });
    it("a flight meeting a booked train needs 3 h", () => {
      const cs = consequences(hub("train"), [onward], { legId: "a", option: opt("2024-10-28T07:00", "2024-10-28T10:00", "fly") }, END);
      expect(clashes(cs).map((x) => x.why)).toEqual(["short_connection"]);
    });
    it("two trains at the same stop need 30 min", () => {
      const rows = hub("train").map((x) => (x.id === "a" ? { ...x, mode: "train" as const } : x));
      const ok = consequences(rows, [onward], { legId: "a", option: opt("2024-10-28T08:00", "2024-10-28T11:30") }, END);
      const short = consequences(rows, [onward], { legId: "a", option: opt("2024-10-28T08:00", "2024-10-28T11:40") }, END);
      expect(clashes(ok)).toEqual([]);
      expect(clashes(short).map((x) => x.why)).toEqual(["short_connection"]);
    });
    it("a booked leg before the option needs the same time before it leaves", () => {
      const rows = hub("fly").map((x) => (x.id === "b" ? { ...x, booking_id: null, depart_at: null, arrive_at: null } : x));
      const inbound: Booked = { id: "b-in", kind: "leg", rowId: "a", from: "2024-10-28T08:00", to: "2024-10-28T11:00", place: "Home", label: "LH 900" };
      const cs = consequences(rows, [inbound], { legId: "b", option: opt("2024-10-28T12:00", "2024-10-28T13:30", "fly") }, END);
      expect(clashes(cs).map((x) => [x.why, x.say])).toEqual([["short_connection", "LH 900 is booked Mon 28 Oct 08:00"]]);
    });
  });

  it("an unchosen leg's option with nothing booked around it gives only the nights consequence", () => {
    const cs = consequences(europe(), [], { legId: "l1", option: opt("2024-11-01T09:00", "2024-11-01T13:00") }, END);
    expect(cs.map((c) => c.kind)).toEqual(["nights", "nights"]);
  });

  it("an option keeping the planned dates still carries its nights chip", () => {
    const cs = consequences(europe(), [], { legId: "l1", option: opt("2024-10-31T09:00", "2024-10-31T13:00") }, END);
    expect(cs.map((c) => c.kind)).toEqual(["nights"]);
    expect(optionChips(cs)).toEqual(["Prague keeps 3 nights"]);
  });

  it("a chosen, unbooked stay whose nights changed goes back to be re-checked", () => {
    const rows = europe({ prg: { chosen_id: "stay-1", status: "book" } });
    const cs = consequences(rows, [], { legId: "l1", option: opt("2024-11-01T09:00", "2024-11-01T13:00") }, END);
    expect(cs.filter((c) => c.kind === "stay_to_recheck")).toEqual([{ kind: "stay_to_recheck", stopId: "prg" }]);
  });

  it("an option leaving a stop with no night says which stop it empties", () => {
    const cs = consequences(europe(), [], { legId: "l1", option: opt("2024-11-02T09:00", "2024-11-03T13:00") }, END);
    expect(cs.filter((c) => c.kind === "empties_stop")).toEqual([{ kind: "empties_stop", stopId: "prg" }]);
  });

  it("optionChips lists the nights chip first, then one chip per clash in route order", () => {
    const cs = consequences(europe(), booked, { legId: "l2", option: opt("2024-11-04T08:00", "2024-11-04T16:00") }, END);
    expect(optionChips(cs)).toEqual([
      "Prague +1 night, Amsterdam 2",
      "Canal House is booked from Sun 3 Nov",
      "Rijksmuseum is booked Mon 4 Nov 09:00",
    ]);
  });

  it("consequences never returns a moved trip end; past_end instead", () => {
    const cs = consequences(europe(), booked, { legId: "l4", option: opt("2024-11-12T09:00", "2024-11-12T12:00") }, END);
    expect(cs.some((c) => c.kind === "past_end")).toBe(true);
    expect(cs.every((c) => ["nights", "clash", "stay_to_recheck", "past_end", "empties_stop"].includes(c.kind))).toBe(true);
    expect(optionChips(cs)[0]).toBe("Past the trip end");
    expect(END).toBe("2024-11-10");
  });
});

describe("optionChipKinds", () => {
  it("names each chip in optionChips order: nights, clashes, warnings", () => {
    const cs = consequences(europe(), booked, { legId: "l2", option: opt("2024-11-04T08:00", "2024-11-04T16:00") }, END);
    const kinds = optionChipKinds(cs);
    expect(kinds).toHaveLength(optionChips(cs).length);
    expect(kinds).toEqual(["nights", "clash", "clash"]);
  });
  it("a late arrival is a warning, after the nights chip", () => {
    const cs: Consequence[] = [{ kind: "nights", stopId: "a", delta: 0, chip: "x" }, { kind: "warning", why: "late_arrival", say: "late" }];
    expect(optionChipKinds(cs)).toEqual(["nights", "warning"]);
  });
});
