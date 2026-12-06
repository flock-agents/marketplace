// Event photos (3.7.0): a source's photo, the calendar's own found ones, the kept copy and its route.
import { describe, it, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { boot } from "./testkit";
import { fillEventPhotos, setPhotoJob, kickPhotos } from "./event-photos";
import { photoPlan, destinationOf, cityOf, type SubjectEvent } from "./photo-subject";
import { photoRoutes, photoStore } from "./photos";

const NOW = () => new Date(2026, 11, 1, 10, 0);
const EMAIL = { source: "email:shiva", label: "Shiva's email" };
const TRIP = { source: "trip:varkala", label: "Christmas in Varkala" };
const PUBLIC: (h: string) => Promise<string[]> = async () => ["93.184.216.34"];
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

/** Wikipedia and the photo hosts, in memory: `wiki` maps a search to its article (title and picture); every https image answers. */
function fakeWeb(wiki: Record<string, { title: string; img: string }>) {
  const asked: string[] = [];
  const fetcher = (async (url: string) => {
    asked.push(url);
    const u = new URL(url);
    if (u.hostname === "en.wikipedia.org") {
      const hit = wiki[u.searchParams.get("gsrsearch") ?? ""];
      return new Response(JSON.stringify({ query: { pages: hit ? [{ title: hit.title, thumbnail: { source: hit.img }, extract: hit.title }] : [] } }), { headers: { "content-type": "application/json" } });
    }
    if (u.pathname.endsWith(".jpg")) return new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
    return new Response("no", { status: 404 });
  }) as unknown as typeof fetch;
  return { fetcher, asked };
}

const dirs: string[] = [];
afterEach(() => { setPhotoJob(null); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "fc-photos-")); dirs.push(d); return d; };
process.on("exit", () => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

async function start(wiki: Record<string, { title: string; img: string }> = {}) {
  const k = await boot({ now: NOW });
  const web = fakeWeb(wiki);
  const store = photoStore({ dir: tmp(), fetch: web.fetcher, resolve: PUBLIC });
  const deps = { kit: k.kit as any, store, now: NOW, fetch: web.fetcher, resolve: PUBLIC };
  const imp = (from: object, ...items: object[]) => k.op("import_events", { ...from, items });
  const fill = () => fillEventPhotos(deps);
  const ev = (title: string) => k.rows("events").find((e: any) => e.title === title);
  return Object.assign(k, { web, store, deps, imp, fill, ev });
}

const BUDAPEST = { title: "Budapest", img: "https://upload.wikimedia.org/a/960px-Budapest.jpg" };

describe("import_events takes a photo", () => {
  it("an item with a photo keeps the link as the source's; the background keeps the calendar's own copy", async () => {
    const k = await start();
    const r = await k.imp(EMAIL, { ref: "s1", title: "Stay at Hotel Josef", date: "2026-12-20", end_date: "2026-12-23", photo: "https://img.example.com/josef.jpg" });
    expect(r.results[0].result).toBe("added");
    expect(k.ev("Stay at Hotel Josef")).toMatchObject({ photo_url: "https://img.example.com/josef.jpg", photo_by: "source", photo: null });
    await k.fill();
    const e = k.ev("Stay at Hotel Josef");
    expect(e.photo).toMatch(/^[a-f0-9]{64}$/);
    // Never looked up: Wikipedia was not asked.
    expect(k.web.asked.some((u) => u.includes("wikipedia"))).toBe(false);
  });

  it("an item without a photo has none from the source; a link that is not https is refused, naming the field", async () => {
    const k = await start();
    await k.imp(EMAIL, { ref: "d1", title: "Dentist", date: "2026-12-05" });
    expect(k.ev("Dentist")).toMatchObject({ photo: null, photo_url: null, photo_by: null });
    const r = await k.imp(EMAIL, { ref: "x", title: "Zoo", date: "2026-12-06", photo: "http://img.example.com/zoo.jpg" });
    expect(r.results[0]).toMatchObject({ result: "refused", reason: expect.stringContaining("photo must be an https link") });
  });

  it("a source's photo wins over a found one, and a later pass never replaces it", async () => {
    const k = await start({ Budapest: BUDAPEST });
    await k.imp(EMAIL, { ref: "f1", title: "Flight to Budapest, LH 763", date: "2026-12-20", start_time: "09:00" });
    await k.fill();
    expect(k.ev("Flight to Budapest, LH 763")).toMatchObject({ photo_by: "found", photo_url: BUDAPEST.img });
    await k.imp(EMAIL, { ref: "f1", title: "Flight to Budapest, LH 763", date: "2026-12-20", start_time: "09:00", photo: "https://img.example.com/danube.jpg" });
    expect(k.ev("Flight to Budapest, LH 763")).toMatchObject({ photo_by: "source", photo_url: "https://img.example.com/danube.jpg", photo: null });
    await k.fill();
    const e = k.ev("Flight to Budapest, LH 763");
    expect(e).toMatchObject({ photo_by: "source", photo_url: "https://img.example.com/danube.jpg" });
    expect(e.photo).toMatch(/^[a-f0-9]{64}$/);
  });

  it("a trip's push gives an email's event the trip's photo; the email's details stay", async () => {
    const k = await start();
    await k.imp(EMAIL, { ref: "m1", match: ["PNR123"], title: "Train to Varkala, 16348", date: "2026-12-24", start_time: "21:00", notes: "Coach B5, seats 11, 12.", changed_at: "2026-11-15T06:59:00Z" });
    const r = await k.imp(TRIP, { ref: "trip:varkala:booking:b1:0", match: ["PNR123"], title: "Train to Varkala", date: "2026-12-24", start_time: "21:00", notes: "Part of Christmas in Varkala",
      photo: "https://img.example.com/varkala-cliff.jpg", travellers: ["Shiva", "Ankita"], changed_at: "2026-11-30T07:00:00Z" });
    expect(r.results[0].result).not.toBe("refused");
    expect(k.rows("events").length).toBe(1);
    expect(k.ev("Train to Varkala, 16348")).toMatchObject({ photo_url: "https://img.example.com/varkala-cliff.jpg", photo_by: "source" });
    expect(k.ev("Train to Varkala, 16348").notes).toContain("Coach B5");
  });

  it("the import itself never waits for the photo: it only kicks the background job", async () => {
    const k = await start();
    let release!: () => void;
    const slow = new Promise<void>((r) => { release = r; });
    setPhotoJob({ ...k.deps, store: { keep: async () => { await slow; return null; }, read: async () => null } });
    const r = await k.imp(EMAIL, { ref: "s9", title: "Stay at Hotel Josef", date: "2026-12-20", photo: "https://img.example.com/josef.jpg" });
    expect(r.results[0].result).toBe("added");
    release();
    await kickPhotos();
  });
});

describe("the calendar finds photos itself for places, never for ordinary events", () => {
  const e = (title: string, more: Partial<SubjectEvent> = {}): SubjectEvent => ({ id: title, title, date: "2026-12-20", end_date: null, location: null, notes: null, kind: "event", repeat: "none", status: "active", ...more });

  it("a journey, a trip over several days, a stay and an outing get one", () => {
    expect(photoPlan(e("Flight to Budapest, LH 763"))).toMatchObject({ why: "travel", asks: [{ query: "Budapest", subject: { kind: "city" } }] });
    expect(photoPlan(e("Goa trip", { end_date: "2026-12-23" }))).toMatchObject({ why: "trip", asks: [{ query: "Goa" }] });
    expect(photoPlan(e("Holiday in Varkala", { end_date: "2026-12-26" }))).toMatchObject({ why: "trip", asks: [{ query: "Varkala" }] });
    // A stay: its site's preview picture, then its name, then the destination its journey went to.
    const flight = e("Flight to Prague", { date: "2026-12-19" });
    const stay = e("Stay at Hotel Josef", { end_date: "2026-12-23", notes: "Booking: https://www.hoteljosef.com/rooms" });
    const p = photoPlan(stay, [flight, stay])!;
    expect(p.why).toBe("stay");
    expect(p.asks).toEqual([{ page: "https://www.hoteljosef.com/rooms" }, { query: "Hotel Josef Prague", subject: { name: "Hotel Josef", city: "Prague" } },
      { query: "Hotel Josef", subject: { name: "Hotel Josef", city: "Prague" } }, { query: "Prague", subject: { name: "Prague", kind: "city" } }]);
    expect(photoPlan(e("Visit to Bannerghatta National Park"))).toMatchObject({ why: "outing", asks: [{ query: "Bannerghatta National Park" }] });
    expect(photoPlan(e("Zoo outing", { location: "Mysore Zoo, Mysuru" }))).toMatchObject({ why: "outing", asks: [{ query: "Mysore Zoo Mysuru" }, { query: "Mysore Zoo" }] });
  });

  it("school, a class, an appointment, a deadline, a repeating event and a meeting get none", () => {
    expect(photoPlan(e("School annual day", { location: "DPS, Bengaluru" }))).toBeNull();
    expect(photoPlan(e("School trip to the zoo"))).toBeNull();
    expect(photoPlan(e("Swimming class", { location: "Ulsoor Lake, Bengaluru" }))).toBeNull();
    expect(photoPlan(e("Dentist appointment", { location: "Smile Clinic, Indiranagar, Bengaluru" }))).toBeNull();
    expect(photoPlan(e("Term 3 fee", { kind: "deadline" }))).toBeNull();
    expect(photoPlan(e("Park run", { repeat: "weekly" }))).toBeNull();
    expect(photoPlan(e("Visit to the museum"), [], { "Visit to the museum": "appointment" })).toBeNull();
    expect(photoPlan(e("Birthday dinner"))).toBeNull();
  });

  it("reads destinations and towns plainly", () => {
    expect(destinationOf("Train to Kochi, 16348")).toBe("Kochi");
    expect(destinationOf("Train KCG to YNK")).toBeNull();
    expect(cityOf("Rybná 20, 110 00 Praha 1, Prague")).toBe("Prague");
    expect(cityOf("Taj Malabar, Willingdon Island, Kochi, Kerala, India")).toBe("Kochi");
    expect(cityOf("Lalbagh")).toBeNull();
  });

  it("a found photo is kept and served; a dentist's event is never looked up; nothing found is remembered", async () => {
    const k = await start({ Budapest: BUDAPEST });
    await k.imp(EMAIL, { ref: "f1", title: "Flight to Budapest", date: "2026-12-20" }, { ref: "d1", title: "Dentist appointment", date: "2026-12-21", location: "Smile Clinic, Bengaluru" },
      { ref: "z1", title: "Flight to Nowhereville", date: "2026-12-22" });
    expect(await k.fill()).toBe(2);
    expect(k.ev("Dentist appointment")).toMatchObject({ photo: null, photo_by: null });
    expect(k.ev("Flight to Nowhereville")).toMatchObject({ photo: null, photo_by: "none" });
    const key = k.ev("Flight to Budapest").photo;
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    const asked = k.web.asked.length;
    expect(await k.fill()).toBe(0);   // all settled: nothing asked again
    expect(k.web.asked.length).toBe(asked);
    // The kept copy, from the calendar's own route.
    const hono = new Hono();
    photoRoutes(hono, k.store);
    const r = await hono.request(`/api/photos/${key}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/jpeg");
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(JPEG);
    expect((await hono.request(`/api/photos/${"0".repeat(64)}`)).status).toBe(404);
    expect((await hono.request("/api/photos/..%2F..%2Fetc")).status).toBe(404);
  });
});

describe("the photo store", () => {
  it("refuses a private host, a page that is not an image, and anything not https", async () => {
    const page = (async () => new Response("<html>", { headers: { "content-type": "text/html" } })) as unknown as typeof fetch;
    const priv = photoStore({ dir: tmp(), fetch: page, resolve: async () => ["10.0.0.5"] });
    expect(await priv.keep("https://intranet.example.com/a.jpg")).toBeNull();
    const html = photoStore({ dir: tmp(), fetch: page, resolve: PUBLIC });
    expect(await html.keep("https://example.com/a.jpg")).toBeNull();
    expect(await html.keep("http://example.com/a.jpg")).toBeNull();
  });
});
