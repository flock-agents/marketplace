// apply_setup { transcript } (agentInterface.setup.read): the fallback that catches answers Butler did not save. One model
// call reads the setup chat for the eight keys; code keeps only values whose quote is in one of the person's lines (never
// Butler's), and saves each key on its own through the brief's route, without `known`: the person's own words, so
// confirmed. Nothing is refused as a batch: a value the brief refuses is left out and the rest are saved.
import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import { readView, heardOf, KEYS, PERSON_WORDS, type Key } from "./items";

/** platform.model as the app is given it: one structured request, JSON back. */
export type SetupModel = { json?: (req: any) => Promise<any> };

/** The brief fields each key is saved in. */
const FIELDS: Record<Key, string[]> = {
  where: ["place"], when: ["start_date", "end_date"], who: ["adults", "children_ages"], from: ["from_place", "travel_modes"],
  stay: ["stay_kinds", "stay_budget_per_night", "stay_budget_min_per_night"], fare: ["flight_budget_per_person"], musts: ["must_haves", "must_dos"], sites: ["stay_sites", "travel_sites"],
};

const SYSTEM = [
  "You read a family's setup chat for a trip and pick out what the family themselves answered.",
  "Lines are \"<name>: <text>\". Lines from \"Butler\" are the assistant's: never take a value from them, only from the family's lines.",
  "For each thing the family answered, give one item with its key, the exact words from their line it comes from (quote), and the value in the fields for that key:",
  "where: place. when: start_date, end_date (YYYY-MM-DD; today's date is given for the year). who: adults (a number), children_ages (numbers).",
  "from: from_place, travel_modes (flight, train, drive). stay: stay_kinds (hotel, homestay, airbnb, resort, other), stay_budget_per_night (a whole number: the most a night), stay_budget_min_per_night (the least, when they gave a range: 10–15k is 10000 and 15000).",
  "fare: flight_budget_per_person (a whole number). musts: must_haves (free_cancellation, kid_friendly, pool, breakfast, elder_friendly), must_dos (things to do, in their words). sites: stay_sites, travel_sites (site names).",
  "A correction gives the whole new value: the trip as saved is given, so \"yes, but Mum isn't coming\" gives who with one adult fewer than saved.",
  "A plain yes, or anything that changes nothing, gives no item. Never guess a value they did not say.",
].join("\n");

const SCHEMA = {
  type: "object", additionalProperties: false, required: ["items"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object", required: ["key", "quote"],
        properties: {
          key: { type: "string", enum: [...KEYS] }, quote: { type: "string" },
          place: { type: "string" }, start_date: { type: "string" }, end_date: { type: "string" },
          adults: { type: "integer" }, children_ages: { type: "array", items: { type: "integer" } },
          from_place: { type: "string" }, travel_modes: { type: "array", items: { type: "string" } },
          stay_kinds: { type: "array", items: { type: "string" } }, stay_budget_per_night: { type: "integer" }, stay_budget_min_per_night: { type: "integer" },
          flight_budget_per_person: { type: "integer" },
          must_haves: { type: "array", items: { type: "string" } }, must_dos: { type: "array", items: { type: "string" } },
          stay_sites: { type: "array", items: { type: "string" } }, travel_sites: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
};

const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();

/** The person's lines: every line not Butler's, its "<name>: " taken off. */
const personLines = (transcript: string) => transcript.split("\n").map((l) => l.trim()).filter(Boolean)
  .filter((l) => !/^butler\s*:/i.test(l)).map((l) => norm(l.replace(/^[^:]{1,60}:\s*/, "")));

export type ApplyResult = { ok: true; saved: Key[]; say?: string } | { ok: false; say: string };

export async function applySetup(hono: Hono<any>, kit: Pick<Kit, "db">, model: SetupModel | undefined, input: Record<string, unknown>,
  headers: Record<string, string>, today: string): Promise<ApplyResult> {
  const raw = input.transcript;
  const transcript = Array.isArray(raw) ? raw.filter((x) => typeof x === "string").join("\n") : typeof raw === "string" ? raw : "";
  if (!transcript.trim()) return { ok: false, say: "transcript is the setup chat as text (setup_transcript)." };
  if (typeof model?.json !== "function") return { ok: true, saved: [], say: "This Flock gives the app no model call: nothing was read." };

  const v = readView(kit);
  const saved = Object.fromEntries(KEYS.map((k) => [k, heardOf(k, v)]).filter(([, h]) => h));
  let res: any;
  try {
    res = await model.json({ tier: "balanced", task: "setup", purpose: "trip setup: read the chat", system: SYSTEM,
      user: JSON.stringify({ today, saved, transcript }), schema: SCHEMA });
  } catch (e) { res = { ok: false, message: e instanceof Error ? e.message : String(e) }; }
  if (!res?.ok) return { ok: true, saved: [], say: `The chat could not be read now (${res?.code ?? "error"}): nothing was saved. Save their answers with set_brief.` };
  const items = Array.isArray(res.json?.items) ? res.json.items : [];

  const theirs = personLines(transcript);
  const out: Key[] = [];
  for (const it of items) {
    const key = it?.key as Key;
    if (!(KEYS as readonly string[]).includes(key) || typeof it.quote !== "string" || !it.quote.trim()) continue;
    const quote = norm(it.quote);
    if (!theirs.some((l) => l.includes(quote))) continue;
    const body: Record<string, unknown> = {};
    for (const f of FIELDS[key]) if (it[f] !== undefined && it[f] !== null) body[f] = it[f];
    if (!Object.keys(body).length) continue;
    // Quotes checked against the person's own lines: their words, confirmed as their own page's would be. Marked in process,
    // never by a header (final review F2).
    const req = new Request("http://app/api/brief", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    PERSON_WORDS.add(req);
    const r = await hono.request(req);
    if (r.ok && !out.includes(key)) out.push(key);
  }
  return { ok: true, saved: out };
}
