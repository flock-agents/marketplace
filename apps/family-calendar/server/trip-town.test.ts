// A trip's town (trip-town.ts) for the trip offer, and the optional `photo` an import may send (3.7.0): stored as given, never
// shown or fetched.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { tripDestination, destinationOf, cityOf, townOfStop, sameTown } from "./trip-town";
import { tripOfferLine } from "./calendar";

const NOW = () => new Date(2026, 11, 1, 10, 0);
const EMAIL = { source: "email:shiva", label: "Shiva's email" };
const TRIP = { source: "trip:varkala", label: "Christmas in Varkala" };

describe("import_events takes a photo and stores it as given", () => {
  const start = async () => {
    const k = await boot({ now: NOW });
    const imp = (from: object, ...items: object[]) => k.op("import_events", { ...from, items }) as Promise<any>;
    const ev = (title: string) => k.rows("events").find((e: any) => e.title === title);
    return Object.assign(k, { imp, ev });
  };

  it("an item with a photo keeps the link; one without has none", async () => {
    const k = await start();
    const r = await k.imp(TRIP, { ref: "s1", title: "Stay at Hotel Josef", date: "2026-12-20", end_date: "2026-12-23", photo: "https://img.example.com/josef.jpg" },
      { ref: "d1", title: "Dentist", date: "2026-12-05" });
    expect(r.results.map((x: any) => x.result)).toEqual(["added", "added"]);
    expect(k.ev("Stay at Hotel Josef").photo).toBe("https://img.example.com/josef.jpg");
    expect(k.ev("Dentist").photo).toBeNull();
  });

  it("a link that is not https is refused, naming the field", async () => {
    const k = await start();
    const r = await k.imp(EMAIL, { ref: "x", title: "Zoo", date: "2026-12-06", photo: "http://img.example.com/zoo.jpg" });
    expect(r.results[0]).toMatchObject({ result: "refused", reason: expect.stringContaining("photo must be an https link") });
  });

  it("a later photo replaces it; a re-send without one keeps it", async () => {
    const k = await start();
    const item = { ref: "s1", title: "Stay at Hotel Josef", date: "2026-12-20", photo: "https://img.example.com/a.jpg" };
    await k.imp(TRIP, item);
    await k.imp(TRIP, { ...item, photo: "https://img.example.com/b.jpg" });
    expect(k.ev("Stay at Hotel Josef").photo).toBe("https://img.example.com/b.jpg");
    const { photo: _, ...bare } = item;
    await k.imp(TRIP, bare);
    expect(k.ev("Stay at Hotel Josef").photo).toBe("https://img.example.com/b.jpg");
  });
});

describe("a trip offer names the trip's town, from its live shapes", () => {
  const onward = { id: "on", title: "Train 06555 SMVB TVCN SPL: SMVT Bengaluru to Varkalasivagiri (PNR 4560634299)", date: "2026-12-25", end_date: "2026-12-26", start_time: "22:00",
    location: "SMVT Bengaluru (SMVB) to Varkalasivagiri (VAK)", notes: "PNR 4560634299", kind: "event", repeat: "none", status: "active" };
  const stay = { id: "st", title: "Stay at PADDLE CULT Varkala", date: "2026-12-26", end_date: "2026-12-29", start_time: "13:00",
    location: "PADDLE CULT Varkala, Black beach road Thiruvambadi, beach, Varkala, Kerala 695141", notes: "Ref 44907768926723363433", kind: "event", repeat: "none", status: "active" };
  const back = { id: "bk", title: "Train 06524 TVCN SMVB SPL: Varkalasivagiri to SMVT Bengaluru (PNR 4702259554)", date: "2026-12-29", end_date: "2026-12-30", start_time: "15:49",
    location: "Varkalasivagiri (VAK) to SMVT Bengaluru (SMVB)", notes: "PNR 4702259554", kind: "event", repeat: "none", status: "active" };
  const all = [onward, stay, back];
  const types = { on: "journey", st: "stay", bk: "journey" };

  // Live 2026-12-07: the offer said "Your train to Varkalasivagiri on 25 Dec".
  it("names the trip's town, not the station", () => {
    expect(tripDestination(all, types)).toBe("Varkala");
    const group = all.map((e) => ({ e: e as any, type: (types as Record<string, string>)[e.id] }));
    expect(tripOfferLine(group)).toBe("Your train to Varkala on 25 Dec is on the calendar. Want a trip dashboard for it?");
    // No town known: today's wording, the words after "to".
    expect(tripOfferLine([{ e: { ...onward, title: "Train to KCG", location: null } as any, type: "journey" }])).toBe("Your train to KCG on 25 Dec is on the calendar. Want a trip dashboard for it?");
  });

  it("never names home: the household's town, else where the first journey left from", () => {
    expect(tripDestination([onward, back], types, "Bengaluru")).toBe("Varkalasivagiri");
    expect(tripDestination([onward, back], types)).toBe("Varkalasivagiri");
  });

  it("reads towns from stations, journeys and addresses", () => {
    expect(cityOf(stay.location)).toBe("Varkala");
    expect(townOfStop("SMVT Bengaluru (SMVB)")).toBe("Bengaluru");
    expect(townOfStop("Kochi International Airport")).toBe("Kochi");
    expect(sameTown("SMVT Bengaluru", "Bengaluru")).toBe(true);
    expect(destinationOf("Train to Kochi, 16348")).toBe("Kochi");
    expect(destinationOf("Train KCG to YNK")).toBeNull();
    expect(cityOf("Rybná 20, 110 00 Praha 1, Prague")).toBe("Prague");
    expect(cityOf("Taj Malabar, Willingdon Island, Kochi, Kerala, India")).toBe("Kochi");
    expect(cityOf("Lalbagh")).toBeNull();
  });
});
