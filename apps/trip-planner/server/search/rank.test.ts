// Ranking expectations come from the owner's order, not from the prompt:
// rating (to the half point) first, then how the rooms look, then nearness to the family's plans,
// then what recent reviews say, then the cheapest price. Five cards are shown.
import { describe, it, expect } from "bun:test";
import { rankStays, rankFlights, rankTravel } from "./rank";
import type { CandidateRow, Trip } from "./types";
import { travelMinutes } from "./travel";

// Four nights (20 → 24 Dec), budget ₹8,000 a night, a family of four.
const BRIEF: any = { start_date: "2026-12-20", end_date: "2026-12-24", adults: 2, children_ages: [6, 9], stay_budget_per_night: 8000, flight_budget_per_person: 8000 };
const NIGHTS = 4;

const rooms = (id: string, k: number) => Array.from({ length: k }, (_, i) => `https://img/${id}/room${i + 1}.jpg`);
const stay = (id: string, o: { rating?: number | null; reviews?: number | null; perNight?: number; minutes?: number | null; photos?: unknown[]; labels?: string[] } = {}): CandidateRow => ({
  id, kind: "stay", key: id, name: `Stay ${id}`, lat: null, lng: null,
  rating: o.rating === undefined ? 9 : o.rating, rating_site: "booking", reviews: o.reviews === undefined ? 200 : o.reviews,
  offers: [{ site: "booking", price_total: (o.perNight ?? 6000) * NIGHTS, url: `https://b/${id}` }],
  photos: (o.photos ?? rooms(id, 1)) as string[], recent_reviews: [], trip: null, property_token: null,
  state: "finalist", minutes_to_activities: o.minutes === undefined ? 20 : o.minutes, labels: o.labels ?? [],
});

type Item = { id: string; room_photos: number; reviews_signal: number; why: string };
const fakeModel = (answer: ((req: any) => any) | Item[]) => {
  const calls: any[] = [];
  return {
    calls,
    async json(req: any) {
      calls.push(req);
      if (typeof answer === "function") return answer(req);
      return { ok: true, json: { items: answer }, model: "fake" };
    },
  };
};
const item = (id: string, room_photos = 3, reviews_signal = 0, why = `model says ${id}`): Item => ({ id, room_photos, reviews_signal, why });
const order = (rows: CandidateRow[]) => rows.filter((r) => r.state === "shown").sort((a, b) => (a.rank as number) - (b.rank as number)).map((r) => r.id);

describe("rank stays", () => {
  it("one model call with every photo (any kind, https only), at most three each", async () => {
    const rows = [
      // Parallel's listing photo, a plain-http link (never sent), an older {url, room} row (its url counts), then rooms.
      stay("a", { photos: ["https://img/a/pool.jpg", "http://img/a/plain.jpg", { url: "https://img/a/lobby.jpg", room: false }, ...rooms("a", 5)] }),
      stay("b", { photos: rooms("b", 1) }),
      stay("c", { photos: [] }),
      stay("d", { photos: rooms("d", 4) }),
      stay("e", { photos: rooms("e", 4) }),
    ];
    const model = fakeModel(rows.map((r) => item(r.id as string)));
    await rankStays(rows, BRIEF, model);
    expect(model.calls.length).toBe(1);
    const req = model.calls[0];
    expect(req.tier).toBe("balanced");
    // Counted under its own task (manifest model.tasks.rank), so a burst of ranking never waits on the setup's limits.
    expect(req.task).toBe("rank");
    const urls: string[] = req.images.map((i: any) => i.url);
    // Every image is a bare https {url}; any photo goes, not only rooms.
    expect(req.images.every((i: any) => Object.keys(i).join() === "url" && i.url.startsWith("https://"))).toBe(true);
    // One per option before anyone's second, three at most each: a1 b1 d1 e1, a2 d2 e2, a3 d3 e3.
    expect(urls.map((u) => u.split("/").slice(-2).join("/"))).toEqual([
      "a/pool.jpg", "b/room1.jpg", "d/room1.jpg", "e/room1.jpg",
      "a/lobby.jpg", "d/room2.jpg", "e/room2.jpg",
      "a/room1.jpg", "d/room3.jpg", "e/room3.jpg",
    ]);
    // The user JSON says which image numbers (1-based) belong to which option; an option with no photos still goes.
    const user = JSON.parse(req.user);
    const byId = Object.fromEntries(user.options.map((o: any) => [o.id, o]));
    expect(Object.keys(byId).sort()).toEqual(["a", "b", "c", "d", "e"]);
    expect(byId.c.images).toEqual([]);
    for (const o of user.options) for (const n of o.images) expect(urls[n - 1]).toContain(`/${o.id}/`);
    expect(byId.a.price_per_night).toBe(6000);
  });

  it("never sends more than twelve images, still one each first", async () => {
    const rows = Array.from({ length: 7 }, (_, i) => stay(`s${i}`, { photos: rooms(`s${i}`, 3) }));
    const model = fakeModel(rows.map((r) => item(r.id as string)));
    await rankStays(rows, BRIEF, model);
    const urls: string[] = model.calls[0].images.map((i: any) => i.url);
    expect(urls.length).toBe(12);
    // Seven firsts, then five seconds; nobody has a third.
    for (let i = 0; i < 7; i++) expect(urls.filter((u) => u.includes(`/s${i}/`)).length).toBe(i < 5 ? 2 : 1);
    expect(urls.some((u) => u.endsWith("room3.jpg"))).toBe(false);
  });

  it("rating outranks nicer photos", async () => {
    const rows = [stay("pretty", { rating: 8.5 }), stay("solid", { rating: 9.0 })];
    const out = await rankStays(rows, BRIEF, fakeModel([item("pretty", 5), item("solid", 2)]));
    expect(order(out)).toEqual(["solid", "pretty"]);
  });

  it("photos break a rating tie", async () => {
    // 8.9 and 8.6 are both 8.5 to the half point: the nicer rooms win even with the lower score.
    const rows = [stay("higher", { rating: 8.9 }), stay("nicer", { rating: 8.6 })];
    const out = await rankStays(rows, BRIEF, fakeModel([item("higher", 3), item("nicer", 5)]));
    expect(order(out)).toEqual(["nicer", "higher"]);
  });

  it("nearness breaks a photo tie", async () => {
    const rows = [stay("far", { minutes: 40 }), stay("unknown", { minutes: null }), stay("near", { minutes: 15 })];
    const out = await rankStays(rows, BRIEF, fakeModel([item("far"), item("unknown"), item("near")]));
    expect(order(out)).toEqual(["near", "far", "unknown"]);
  });

  it("price is the last tie-breaker", async () => {
    const rows = [
      stay("dear", { perNight: 7000 }), stay("cheap", { perNight: 5000 }),
      // What reviews say comes before price.
      stay("praised", { perNight: 7900 }),
    ];
    const out = await rankStays(rows, BRIEF, fakeModel([item("dear"), item("cheap"), item("praised", 3, 2)]));
    expect(order(out)).toEqual(["praised", "cheap", "dear"]);
  });

  it("shows five, ranked one to five, and uses the model's line", async () => {
    const rows = Array.from({ length: 7 }, (_, i) => stay(`s${i}`, { perNight: 5000 + i * 100 }));
    const long = "x".repeat(200);
    const out = await rankStays(rows, BRIEF, fakeModel(rows.map((r, i) => item(r.id as string, 3, 0, i === 0 ? long : `fine ${i}`))));
    expect(out.length).toBe(7);
    expect(order(out)).toEqual(["s0", "s1", "s2", "s3", "s4"]);
    expect(out.filter((r) => r.state === "shown").map((r) => r.rank).sort()).toEqual([1, 2, 3, 4, 5]);
    expect(out.filter((r) => r.state !== "shown").every((r) => r.rank == null)).toBe(true);
    expect(out.find((r) => r.id === "s1")!.why).toBe("fine 1");
    expect((out.find((r) => r.id === "s0")!.why as string).length).toBeLessThanOrEqual(120);
    expect(out.every((r) => !(r.labels as string[]).includes("photos_unchecked"))).toBe(true);
  });

  it("model down ranks by code and says so", async () => {
    const rows = [
      stay("near", { rating: 8.6, reviews: 1234, minutes: 12, perNight: 6800, labels: ["few_reviews"] }),
      stay("far", { rating: 8.7, reviews: 300, minutes: 45, perNight: 5000 }),
      stay("top", { rating: 9.4, reviews: 80, minutes: 30, perNight: 7500 }),
      stay("bare", { rating: null, reviews: null, minutes: null, perNight: 9000 }),
      stay("low", { rating: 8.1, reviews: 50, minutes: 5, perNight: 4000 }),
      stay("lower", { rating: 8.0, reviews: 50, minutes: 50, perNight: 4000 }),
    ];
    const downs = [
      async () => ({ ok: false, code: "out_of_credits", message: "no credits" }),
      async () => { throw new Error("boom"); },
      async () => ({ ok: true, model: "m" }),
      async () => ({ ok: true, json: { nope: 1 }, model: "m" }),
    ];
    for (const down of downs) {
      const model = fakeModel(down);
      const out = await rankStays(rows, BRIEF, model);
      // Rating to the half point, then nearness, then price: top (9.0), near (8.5, 12 min), far (8.5, 45 min), low (8.0, 5 min), lower.
      expect(order(out)).toEqual(["top", "near", "far", "low", "lower"]);
      const shown = out.filter((r) => r.state === "shown");
      for (const r of shown) {
        expect(r.labels as string[]).toContain("photos_unchecked");
        expect(r.why as string).toEndWith("Photos not checked.");
      }
      const near = out.find((r) => r.id === "near")!;
      expect(near.labels).toEqual(["few_reviews", "photos_unchecked"]);
      expect(near.why).toBe("8.6 on Booking · ₹1,200 under budget. Photos not checked.");
      const bare = out.find((r) => r.id === "bare")!;
      expect(bare.state).not.toBe("shown");
      expect(bare.why).toBe("₹1,000 over budget. Photos not checked.");
    }
  });

  it("no model at all is the same as the model being down", async () => {
    const out = await rankStays([stay("a", { rating: 9 }), stay("b", { rating: 8 })], BRIEF, undefined);
    expect(order(out)).toEqual(["a", "b"]);
    expect(out.every((r) => (r.labels as string[]).includes("photos_unchecked"))).toBe(true);
  });

  it("unknown ids from the model are ignored", async () => {
    const rows = [stay("a", { rating: 9 }), stay("b", { rating: 9, perNight: 7000, reviews: 40, minutes: 25 })];
    const out = await rankStays(rows, BRIEF, fakeModel([item("ghost", 5, 2), item("a", 4, 1, "Lovely rooms.")]));
    expect(out.map((r) => r.id).sort()).toEqual(["a", "b"]);
    const a = out.find((r) => r.id === "a")!, b = out.find((r) => r.id === "b")!;
    expect(a.why).toBe("Lovely rooms.");
    expect(a.labels).toEqual([]);
    // The model said nothing about b: its photos were not judged and its line is the code's.
    expect(b.labels).toEqual(["photos_unchecked"]);
    expect(b.why).toBe("9 on Booking · ₹1,000 under budget. Photos not checked.");
    expect(order(out)).toEqual(["a", "b"]);
  });

  it("a finalist with no photos is ranked in code, unchecked, while the others are judged", async () => {
    // Same rating band: the judged one comes first even with a photo score of 0 and a dearer price.
    const rows = [stay("bare", { photos: [], perNight: 4000 }), stay("seen", { perNight: 7000 })];
    // The model answers for both, but "bare" sent no photo: its verdict does not count.
    const out = await rankStays(rows, BRIEF, fakeModel([item("bare", 5, 2, "Gorgeous rooms."), item("seen", 0, 0, "Plain rooms.")]));
    expect(order(out)).toEqual(["seen", "bare"]);
    const bare = out.find((r) => r.id === "bare")!;
    expect(bare.labels).toEqual(["photos_unchecked"]);
    expect(bare.why).toBe("9 on Booking · ₹4,000 under budget. Photos not checked.");
    expect((bare.scores as any).room_photos).toBeNull();
    expect(out.find((r) => r.id === "seen")!.why).toBe("Plain rooms.");
  });

  it("no photos for anyone: no model call, all ranked in code", async () => {
    const model = fakeModel([]);
    const out = await rankStays([stay("a", { photos: [] }), stay("b", { photos: ["http://img/b/1.jpg"], rating: 8 })], BRIEF, model);
    expect(model.calls.length).toBe(0);
    expect(order(out)).toEqual(["a", "b"]);
    expect(out.every((r) => (r.labels as string[]).includes("photos_unchecked"))).toBe(true);
  });
});

describe("rank in code", () => {
  // Hotels in Munnar town; approved plans with coordinates.
  const TEA_MUSEUM = { name: "Tea Museum", lat: 10.0866, lng: 77.0629 };
  const DAM = { name: "Mattupetty Dam", lat: 10.1066, lng: 77.1237 };
  const at = (r: CandidateRow, lat: number, lng: number): CandidateRow => ({ ...r, lat, lng });

  it("with no model: rating band, then nearness, then price; the why line names the nearest plan", async () => {
    const rows = [
      at(stay("cheap-far", { rating: 8.7, minutes: 40, perNight: 5000 }), 10.02, 77.06),
      at(stay("near", { rating: 8.9, minutes: 12, perNight: 6800 }), 10.088, 77.064),
      at(stay("best", { rating: 9.1, minutes: 50, perNight: 7900 }), 10.03, 77.05),
      at(stay("near-dear", { rating: 8.5, minutes: 12, perNight: 7500 }), 10.088, 77.064),
      { ...at(stay("tier", { rating: null, reviews: null, minutes: 5, perNight: 6000 }), 10.1, 77.12), rating_site: null, rating_tier: "excellent" as const },
    ];
    const out = await rankStays(rows, BRIEF, undefined, [DAM, TEA_MUSEUM]);
    // tier (excellent = 9) and best (9.1) share the 9 band: nearer first. Then the 8.5 band: 12 min, 12 min (cheaper first), 40 min.
    expect(order(out)).toEqual(["tier", "best", "near", "near-dear", "cheap-far"]);
    const mins = travelMinutes({ lat: 10.088, lng: 77.064 }, TEA_MUSEUM);
    expect(out.find((r) => r.id === "near")!.why).toBe(`8.9 on Booking · ${mins} min from Tea Museum · ₹1,200 under budget. Photos not checked.`);
    expect(out.find((r) => r.id === "tier")!.why).toBe(`Rated excellent · ${travelMinutes({ lat: 10.1, lng: 77.12 }, DAM)} min from Mattupetty Dam · ₹2,000 under budget. Photos not checked.`);
    // No budget: the price per night instead; no plans: no minutes.
    const plain = await rankStays([stay("p", { perNight: 6800 })], { ...BRIEF, stay_budget_per_night: null }, undefined);
    expect(plain[0].why).toBe("9 on Booking · ₹6,800/night. Photos not checked.");
  });
});

let seq = 0;
const flight = (o: { stops?: number; duration?: number; arrive?: string; depart?: string; total?: number; baggage?: number; carrier?: string; number?: string; from?: string; to?: string; day?: string; arriveDay?: string }): CandidateRow => {
  const number = o.number ?? `6E ${100 + ++seq}`;
  const day = o.day ?? "2026-12-20";
  const trip: Trip = {
    number, carrier: o.carrier ?? "IndiGo", from: o.from ?? "BLR", to: o.to ?? "COK",
    depart_at: `${day}T${o.depart ?? "06:00"}`, arrive_at: `${o.arriveDay ?? day}T${o.arrive ?? "10:00"}`,
    stops: o.stops ?? 0, duration_min: o.duration ?? 75, ...(o.baggage != null ? { baggage_kg: o.baggage } : {}),
  };
  return {
    id: number, kind: "flight", key: number, name: number, lat: null, lng: null, rating: null, rating_site: null, reviews: null,
    offers: [{ site: "google", price_total: o.total ?? 24000, url: `https://f/${number}` }], photos: [], recent_reviews: [], trip, property_token: null, state: "finalist",
  };
};

describe("rank flights", () => {
  it("flights: non-stop before cheaper one-stop", () => {
    const cheap = flight({ number: "AI 1", stops: 1, duration: 60, total: 12000 });
    const direct = flight({ number: "6E 2", stops: 0, duration: 90, total: 28000 });
    expect(order(rankFlights([cheap, direct], BRIEF))).toEqual(["6E 2", "AI 1"]);
  });

  it("flights: shorter, then arriving in time for check-in, then cheaper", () => {
    // Check-in 14:00: arriving 10:00 or later fits; 06:30 means a long wait.
    const rows = [
      flight({ number: "F1", duration: 80, arrive: "11:00", total: 20000 }),
      flight({ number: "F2", duration: 75, arrive: "06:30", total: 16000 }),
      flight({ number: "F3", duration: 75, arrive: "15:00", total: 22000 }),
      flight({ number: "F4", duration: 75, arrive: "10:00", total: 20000 }),
      flight({ number: "F5", duration: 120, stops: 1, arrive: "12:00", total: 8000 }),
      flight({ number: "F6", duration: 200, stops: 2, arrive: "12:00", total: 8000 }),
    ];
    const out = rankFlights(rows, BRIEF);
    expect(order(out)).toEqual(["F4", "F3", "F2", "F1", "F5"]);
    expect(out.find((r) => r.id === "F6")!.state).not.toBe("shown");
    // A later check-in moves the line: at 18:00, 10:00 is too early and 15:00 fits.
    expect(order(rankFlights(rows, BRIEF, "18:00")).slice(0, 3)).toEqual(["F3", "F2", "F4"]);
  });

  it("flight why line form", () => {
    const a = flight({ carrier: "IndiGo", number: "6E 2131", depart: "06:05", arrive: "07:20", duration: 75, total: 23200, baggage: 15 });
    const b = flight({ carrier: "Air India", number: "AI 503", depart: "09:00", arrive: "12:00", stops: 1, duration: 180, total: 24000 });
    const c = flight({ carrier: "Akasa", number: "QP 11", depart: "13:00", arrive: "17:05", stops: 2, duration: 245, total: 30000 });
    const out = rankFlights([a, b, c], BRIEF);
    // Four travellers: ₹23,200 ÷ 4 = ₹5,800 each.
    expect(out.find((r) => r.id === "6E 2131")!.why).toBe("IndiGo 6E 2131 · 06:05→07:20 · non-stop · 1h 15m · ₹5,800/person, 15 kg bag");
    expect(out.find((r) => r.id === "AI 503")!.why).toBe("Air India AI 503 · 09:00→12:00 · 1 stop · 3h 0m · ₹6,000/person");
    expect(out.find((r) => r.id === "QP 11")!.why).toBe("Akasa QP 11 · 13:00→17:05 · 2 stops · 4h 5m · ₹7,500/person");
  });

  it("arriving the next day does not fit check-in", () => {
    // Same stops and length: the one landing at 23:30 on the first day fits; 01:00 the next day loses a night.
    const late = flight({ number: "N1", depart: "21:50", arrive: "01:00", arriveDay: "2026-12-21", duration: 75, total: 12000 });
    const evening = flight({ number: "E1", depart: "22:15", arrive: "23:30", duration: 75, total: 20000 });
    expect(order(rankFlights([late, evening], BRIEF))).toEqual(["E1", "N1"]);
  });

  it("travel ranks each direction on its own", () => {
    const BRIEF_T = { ...BRIEF, from_place: "Bangalore", place: "Kochi" };
    const out = Array.from({ length: 6 }, (_, i) => flight({ number: `OUT${i}`, total: 16000 + i * 1000 }));
    // The way home: from Kochi to Bangalore on the last day, slower and dearer than every way out.
    const back = Array.from({ length: 3 }, (_, i) => flight({ number: `BACK${i}`, from: "COK", to: "BLR", day: "2026-12-24", stops: 1, duration: 200, total: 30000 + i * 100 }));
    const rows = rankTravel([...back, ...out], BRIEF_T);
    const shown = rows.filter((r) => r.state === "shown");
    expect(shown.filter((r) => String(r.id).startsWith("OUT")).sort((a, b) => (a.rank as number) - (b.rank as number)).map((r) => r.id)).toEqual(["OUT0", "OUT1", "OUT2", "OUT3", "OUT4"]);
    expect(shown.filter((r) => String(r.id).startsWith("BACK")).sort((a, b) => (a.rank as number) - (b.rank as number)).map((r) => [r.id, r.rank])).toEqual([["BACK0", 1], ["BACK1", 2], ["BACK2", 3]]);
    expect(rows.find((r) => r.id === "OUT5")!.state).not.toBe("shown");
    // The check-in rule is for the way out only: an early-morning flight home is not pushed down.
    const home = rankTravel([
      flight({ number: "H1", from: "COK", to: "BLR", day: "2026-12-24", arrive: "06:00", total: 20000 }),
      flight({ number: "H2", from: "COK", to: "BLR", day: "2026-12-24", arrive: "16:00", total: 24000 }),
    ], BRIEF_T);
    expect(order(home)).toEqual(["H1", "H2"]);
  });

  it("travel direction falls back to the dates when the airports say nothing", () => {
    const BRIEF_T = { ...BRIEF, from_place: "Somewhere Small", place: "Kochi" };
    const rows = rankTravel([
      flight({ number: "A", from: "XXX", to: "YYY", day: "2026-12-21" }),
      flight({ number: "B", from: "YYY", to: "XXX", day: "2026-12-23" }),
    ], BRIEF_T);
    expect(rows.map((r) => [r.id, r.rank])).toEqual([["A", 1], ["B", 1]]);
  });
});

describe("rank details", () => {
  it("a judged option with no line gets the code's line without the photos warning", async () => {
    const rows = [stay("a", { rating: 8.6, reviews: 1234, minutes: 12, perNight: 6800 })];
    const out = await rankStays(rows, BRIEF, fakeModel([item("a", 4, 0, "   ")]));
    expect(out[0].why).toBe("8.6 on Booking · ₹1,200 under budget");
    expect(out[0].labels).toEqual([]);
  });

  it("a per-night-only offer is priced the same way everywhere", async () => {
    // ₹5,000/night with no total (₹20,000 for four nights) is cheaper than a ₹24,000 total.
    const perNightOnly = { ...stay("pn"), offers: [{ site: "airbnb", price_per_night: 5000, url: "https://a/pn" } as any, { site: "booking", price_total: 26000, url: "https://b/pn" }] };
    const total = stay("t", { perNight: 6000 });
    const out = await rankStays([total, perNightOnly], BRIEF, fakeModel([item("pn"), item("t")]));
    expect(order(out)).toEqual(["pn", "t"]);
    expect((out.find((r) => r.id === "pn")!.scores as any).price_per_night).toBe(5000);
  });
});

describe("rank tiers", () => {
  it("a tier-only rating orders by its proxy and the why line names the tier", async () => {
    const tierOnly = (id: string, tier: string, perNight = 6000): CandidateRow => ({ ...stay(id, { rating: null, reviews: null, perNight }), rating_site: null, rating_tier: tier as CandidateRow["rating_tier"] });
    // excellent counts as 9, great as 8: a numeric 8.6 sits between them.
    const rows = [tierOnly("g", "great", 5000), stay("n", { rating: 8.6 }), tierOnly("e", "excellent", 7000)];
    const out = await rankStays(rows, BRIEF, undefined);
    expect(order(out)).toEqual(["e", "n", "g"]);
    const e = out.find((r) => r.id === "e")!;
    expect(e.why).toBe("Rated excellent · ₹1,000 under budget. Photos not checked.");
    expect(out.find((r) => r.id === "n")!.why).toStartWith("8.6 on Booking");
  });
});
