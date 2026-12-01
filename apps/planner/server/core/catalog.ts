// The shared dish catalog (kinds.json), optional context only: the planner sees its dish names as ideas, and the pantry gets a
// planned dish's ingredient names when the catalog knows the dish. Planning never depends on it: the plan holds the dish names the
// model chose. A dish the catalog knows also says what it needs the night before (soak, ferment), for the evening reminder.
import catalogJson from "../kinds.json";

type JsonItem = { name: string; aka?: string[]; ingredients?: { name: string }[]; tier?: string; prep?: string };
/** What a dish needs the night before. */
export const PREPS = ["soak_overnight", "ferment_overnight", "set_curd", "marinate"] as const;
export type Prep = (typeof PREPS)[number];
type JsonKind = { name: string; items: JsonItem[] };
const KINDS = (catalogJson as unknown as { kinds: JsonKind[] }).kinds;

/** A name as dishes are compared: lowercase letters and digits, single spaces. */
export const norm = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

const ITEMS = new Map<string, JsonItem>();
for (const k of KINDS) for (const it of k.items) for (const n of [it.name, ...(it.aka ?? [])]) if (!ITEMS.has(norm(n))) ITEMS.set(norm(n), it);

/** The ingredient names of a dish the catalog knows by this name; [] for one it does not. */
export const ingredientsOf = (dish: string): string[] => (ITEMS.get(norm(dish))?.ingredients ?? []).map((i) => i.name);
/** What a dish the catalog knows needs the night before; null for none or a dish it does not know. */
export const prepOf = (dish: string): Prep | null => { const p = ITEMS.get(norm(dish))?.prep; return (PREPS as readonly string[]).includes(p ?? "") ? (p as Prep) : null; };

/** Dish ideas by kind, one line a kind (rare ones left out), for the planner's prompt. */
export const IDEAS_TEXT = KINDS.map((k) => `${k.name}: ${k.items.filter((i) => i.tier !== "rare").map((i) => i.name).join("; ")}`).join("\n");
