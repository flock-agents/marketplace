// The Week page's link, a list in words, and what a recipe's link says about itself (where it is from, its thumbnail). Text in,
// text out: nothing here reads the database, and nothing imported here is server-only, so the pages can use it too.
import { asMeasure, measureWord } from "./core/nutrition";
/** "a", "a and b", "a, b and c". */
export const andList = (xs: string[]): string => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** The link to the Week page, opening the week planned (`weekStart`, its Monday). `flock_scope=app` marks it for Flock, which signs
 *  the person in to this app only and drops the marker. */
export function weekLink(basePath: string, weekStart?: string): string { return `${basePath}/?flock_scope=app#/week${weekStart ? `?week=${weekStart}` : ""}`; }

// ── Recipe links ──

/** A link read as a URL, or null when it is not one. */
const urlOf = (link: string): URL | null => { try { return new URL(link.trim()); } catch { return null; } };
/** A site's name without the "www." or "m." in front. */
export const hostOf = (url: URL): string => url.hostname.toLowerCase().replace(/^(www|m)\./, "");

export function linkSource(url: string): "instagram" | "youtube" | "other" {
  const u = urlOf(url), host = u ? hostOf(u) : "";
  if (host === "instagram.com" || host === "instagr.am") return "instagram";
  return host === "youtube.com" || host === "youtu.be" ? "youtube" : "other";
}

/** A YouTube video's id, from youtube.com/watch?v=, youtu.be/ and /shorts/ links; null for any other link. */
export function youtubeId(url: string): string | null {
  const u = urlOf(url);
  if (!u || linkSource(url) !== "youtube") return null;
  const id = hostOf(u) === "youtu.be" ? u.pathname.split("/")[1]
    : u.pathname === "/watch" ? u.searchParams.get("v")
    : /^\/shorts\/([^/]+)/.exec(u.pathname)?.[1];
  return id || null;
}

export function youtubeThumb(url: string): string | null {
  const id = youtubeId(url);
  return id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null;
}

/** The one offer of nutrition tracking for the family, said once after the family OKs the first plan (owner, 15 Dec). */
export const NUTRITION_OFFER = "Want me to track protein, carbs and calories for the family?";


/** A dish on a read-back plate: its portion in its unit; null when none yet. */
export type ReadBackDish = { dish: string; count: number | null; unit: string };
/** The family's portions read-back when tracking turns on (owner, 16 Dec: one message for the house), its text, sent
 *  unchanged: "I have assumed adult portion sizes for you and Asha, and child for Kabir, correct me if I am wrong." (people by
 *  their stage word in order, anyone with none first and without one; "you" for the sender), then one day's meals, each with one
 *  line a person ("Kabir: Aloo paratha 1 · Curd ½ katori"). `day`: "Tomorrow", or the weekday of the next planned day. A dish with
 *  no portion yet says so. */
export function readBack(people: readonly { name: string; stage: string | null }[], day: string | null,
  meals: readonly { meal: string; plates: { name: string; dishes: ReadBackDish[] }[] }[]): string {
  const groups: { stage: string | null; names: string[] }[] = [];
  for (const p of people) {
    const g = groups.find((x) => x.stage === p.stage) ?? (groups.push({ stage: p.stage, names: [] }), groups[groups.length - 1]);
    g.names.push(p.name);
  }
  groups.sort((a, b) => Number(a.stage !== null) - Number(b.stage !== null));
  const parts = groups.map((g, i) => `${i ? `${g.stage} ` : `${g.stage ? `${g.stage} ` : ""}portion sizes `}for ${andList(g.names)}`);
  const said = parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
  return [...(said ? [`I have assumed ${said}, correct me if I am wrong.`] : []), ...(day && meals.length ? [`${day}:`] : []),
    ...meals.flatMap((m) => [`${m.meal}:`, ...m.plates.map((p) => `${p.name}: ${p.dishes.map((d) => `${d.dish} ${d.count === null ? "(not counted yet)" : shortAmount(d.count, d.unit)}`).join(" · ")}`)])].join("\n");
}
const FRACTION_SIGN: Record<number, string> = { 0.25: "¼", 0.5: "½", 0.75: "¾" };
/** A count in the read-back's short style: "2", "½ katori", "1½ big bowls", "2 tbsp"; to the nearest quarter, a piece by its number only. */
const shortAmount = (count0: number, unit: string): string => {
  const count = Math.max(0.25, Math.round(count0 * 4) / 4);
  const n = Math.floor(count), f = count - n;
  const num = `${n || ""}${FRACTION_SIGN[f] ?? ""}` || "0";
  return unit === "piece" ? num : `${num} ${unitWord(count, unit)}`;
};

const plural = (word: string, n: number): string => (n === 1 || /s$/.test(word) ? word : `${word}s`);
/** A measure's word for a count ("katoris", "big bowls", "glasses"; tbsp and tsp never change); a word that is no measure as it is. */
const unitWord = (count: number, unit: string): string => { const m = asMeasure(unit); return m ? measureWord(count, m) : unit; };

const article = (w: string) => (/^[aeiou]/i.test(w) ? "an" : "a");
const FRACTION: Record<number, string> = { 0.25: "a quarter", 0.5: "half", 0.75: "three-quarters" };
/** A count of something in one style a family reads (owner, 15 Dec): fractions in words, whole numbers as digits ("one and a
 *  quarter"): "2 rotis", "a roti", "half a roti", "a katori of dal", "half a katori of dal", "a quarter of a katori of dal",
 *  "three-quarters of a big bowl of rice", "2 katoris of dal", "1 and a half glasses of milk"; under an eighth, "a little dal"; a tbsp or tsp
 *  keeps its short form. Counts are said to the nearest quarter. */
export function amountText(count0: number, unit: string | undefined, name: string): string {
  if (count0 < 0.125) return `a little ${name}`;
  const count = Math.round(count0 * 4) / 4;
  const n = Math.floor(count), f = count - n;
  const half = f === 0.5 ? "a half" : FRACTION[f];
  if (!unit || unit === "piece") {
    if (!f) return n === 1 ? `${article(name)} ${name}` : `${n} ${plural(name, n)}`;
    if (!n) return f === 0.5 ? `half ${article(name)} ${name}` : `${FRACTION[f]} of ${article(name)} ${name}`;
    return `${n} and ${half} ${plural(name, 2)}`;
  }
  const u = (k: number) => unitWord(k, unit);
  if (!f) return n === 1 ? `${article(unit)} ${unit} of ${name}` : `${n} ${u(n)} of ${name}`;
  if (!n) return f === 0.5 ? `half ${article(unit)} ${unit} of ${name}` : `${FRACTION[f]} of ${article(unit)} ${unit} of ${name}`;
  return `${n} and ${half} ${u(2)} of ${name}`;
}

