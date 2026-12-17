import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { seedBody } from "@flock/app-kit";
import { stops, activities } from "./schema";
import { setRoute } from "../route/ops";

type Stop = typeof stops.$inferInsert;
const exact = { coord: "exact" } as const;

/** A fictional Munnar trip in December 2026. Flights: day/time = departure, end_day/end_time = arrival. Stays: day = check-in, end_day = check-out. */
export const sampleStops = (): Stop[] => [
  { day: "2026-12-18", time: "06:15", end_day: "2026-12-18", end_time: "07:45", kind: "flight", title: "Flight BLR to COK",
    place: "Bengaluru Airport", lat: 13.1986, lng: 77.7066, to_place: "Kochi Airport", to_lat: 10.152, to_lng: 76.4019, number: "6E 7145", ...exact },
  { day: "2026-12-18", time: "08:30", end_time: "12:00", kind: "transit", title: "Cab from Kochi airport to the tea resort",
    place: "Kochi Airport", lat: 10.152, lng: 76.4019, to_place: "Munnar", to_lat: 10.0889, to_lng: 77.0595, ...exact },
  { day: "2026-12-18", time: "13:00", end_day: "2026-12-20", kind: "stay", title: "Tea estate resort, Munnar",
    place: "Munnar", lat: 10.0889, lng: 77.0595, ...exact },
  { day: "2026-12-19", time: "09:00", kind: "activity", title: "Eravikulam National Park",
    place: "Eravikulam National Park", lat: 10.1633, lng: 77.0618, note: "Book the entry slot early", ...exact },
  { day: "2026-12-19", time: "15:00", kind: "activity", title: "Tea Museum",
    place: "Tea Museum, Munnar", lat: 10.0866, lng: 77.0629, ...exact },
  { day: "2026-12-20", time: "11:00", end_time: "12:00", kind: "transit", title: "Cab from the resort to the lake cottage",
    place: "Munnar", lat: 10.0889, lng: 77.0595, to_place: "Top Station", to_lat: 10.1237, to_lng: 77.2307, ...exact },
  { day: "2026-12-20", time: "14:00", end_day: "2026-12-22", kind: "stay", title: "Lake cottage near Top Station",
    place: "Top Station", lat: 10.1237, lng: 77.2307, ...exact },
  { day: "2026-12-21", time: "10:00", kind: "activity", title: "Mattupetty Dam boat ride",
    place: "Mattupetty Dam", lat: 10.1066, lng: 77.1237, ...exact },
  { day: "2026-12-22", time: "20:00", end_day: "2026-12-22", end_time: "21:20", kind: "flight", title: "Flight COK to BLR",
    place: "Kochi Airport", lat: 10.152, lng: 76.4019, to_place: "Bengaluru Airport", to_lat: 13.1986, to_lng: 77.7066, number: "6E 7146", ...exact },
];

/** The sample route: Europe in four stops, built through the same code the agent's set_route uses (no change-log entry: it is not the person's edit). */
export const sampleRoute = { start: { place: "Home", date: "2027-10-28" }, stops: [{ place: "Budapest", nights: 3 }, { place: "Prague", nights: 3 }, { place: "Amsterdam", nights: 3 }, { place: "Paris", nights: 3 }], end: { place: "Home", date: "2027-11-10" } };

/** One second apart and all in the past, so the rows keep this order instead of tying on created_at. */
export const staggered = <T extends object>(rows: T[], from = new Date()) =>
  rows.map((r, i) => ({ ...r, created_at: new Date(from.getTime() - (rows.length - i) * 1000).toISOString() }));

export async function seed(db: BunSQLiteDatabase<any>) {
  setRoute({ db, sqlite: (db as any).$client, emitChange: () => {} } as any, sampleRoute, "agent", "app", { log: false });
  const madeStops = await db.insert(stops).values(staggered(sampleStops())).returning();
  const madeActivities = await db.insert(activities).values(staggered([
    { name: "Tea Museum", place: "Tea Museum, Munnar", lat: 10.0866, lng: 77.0629, source: "family", status: "approved" },
    { name: "Mattupetty Dam boat ride", place: "Mattupetty Dam", lat: 10.1066, lng: 77.1237, why: "Short, easy and good with children", source: "agent", status: "suggested" },
  ])).returning();
  // Sample pages for a stop and a thing to do, so a row's page shows what its notes can hold.
  const park = madeStops.find((r) => r.title === "Eravikulam National Park");
  if (park) seedBody(db, "stops", park.id, SAMPLE_PARK_BODY);
  const museum = madeActivities.find((r) => r.name === "Tea Museum");
  if (museum) seedBody(db, "activities", museum.id, SAMPLE_MUSEUM_BODY);
}

const SAMPLE_PARK_BODY = [
  { type: "Heading", props: { level: 3, children: "Before you go" } },
  { type: "Checklist", props: { items: [
    { id: "slot", label: "Book the entry slot online", done: false },
    { id: "jacket", label: "Carry a light jacket, it is cold up top", done: false },
    { id: "water", label: "Water and snacks for the walk", done: true },
  ] } },
];
const SAMPLE_MUSEUM_BODY = [
  { type: "Markdown", props: { text: "Open 9 am to 5 pm, closed on Mondays. The tasting at the end is the best part." } },
];
