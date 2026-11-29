// The outline (spec 2026-11-29 "The flow" step 6): the family's saved meals read back in their shape, plus the special lines
// already saved, as one short WhatsApp message ending on "Anything special ...? Or is this right?". Pure, no model: from the
// saved slots and their templates, the family's own dishes and the rules, in the family's own words where saved.
//
//   One line a main meal: its usual shape ("rice, one gravy (sambar, rasam or kootu) and one dry sabzi"), the shapes kept to
//   days ("Thu/Fri: burger or roll"), the days it is eaten out or ordered in, and beside it the boxes and own plates of that
//   meal ("Agastya's box (school days): plain paratha and the lunch sabzi"). A swap sits on the part it swaps
//   ("rotis (dad: plain paratha)"). Then one line of the special lines (a diet, a food someone doesn't eat, an allergy, a fast).
import type { Db } from "./family";
import { WEEKDAYS } from "./dates";
import { isItemsPart, isKindPart, isLinkedPart, type MealTemplate, type TemplatePart } from "./kinds";
import { ruleSaid } from "./setup";
import { listLibrary, listRules, listSlots, type LibraryDish, type Rule, type Slot } from "./slotStore";
import { targetText } from "./targets";

export const OUTLINE_ASK = "Anything special, like something someone doesn't eat, an allergy or a fasting day? Or is this right?";
export const OUTLINE_UPDATED_ASK = "Is this right now?";
/** The most of the family's dishes named for one part. */
const NAMES_MAX = 5;

export type OutlineSlot = Pick<Slot, "name" | "kind" | "addon_of" | "usual_people" | "days" | "skip_days" | "templates">;
export type OutlineDish = Pick<LibraryDish, "slot" | "name" | "kind" | "sub">;
export type OutlineRule = Pick<Rule, "what" | "who" | "slots" | "days" | "items" | "to" | "frequency" | "per_meal" | "fasting_food" | "quote" | "targets" | "gives">
  & Partial<Pick<Rule, "when_present" | "fast" | "source">>;
export type OutlineInput = { slots: OutlineSlot[]; dishes: OutlineDish[]; rules: OutlineRule[] };

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
const same = (a: string | null | undefined, b: string | null | undefined) => norm(a) === norm(b);
const LONG: Record<string, string> = { Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday", Sun: "Sunday" };
const orList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`);
const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
/** Parts joined: "a, b and c"; ", and" before the last when a part has commas of its own. */
const partsList = (xs: string[]) => (xs.length <= 1 ? xs.join("")
  : `${xs.slice(0, -1).join(", ")}${xs.slice(0, -1).some((x) => x.replace(/\([^)]*\)/g, "").includes(",")) ? "," : ""} and ${xs[xs.length - 1]}`);
const lower = (s: string) => s.trim().toLowerCase();
const ordered = (days: readonly string[] | null | undefined) => WEEKDAYS.filter((d) => days?.includes(d));
const everyDay = (days: readonly string[] | null | undefined) => !days?.length || ordered(days).length === 7;
/** Days short: "Thu/Fri"; three or more: "Mon, Wed and Fri". */
const daysShort = (days: readonly string[]) => { const d = ordered(days); return d.length <= 2 ? d.join("/") : andList(d); };
const daysLong = (days: readonly string[]) => andList(ordered(days).map((d) => LONG[d]));
const isWeekdays = (days: readonly string[]) => ordered(days).join() === "Mon,Tue,Wed,Thu,Fri";

/** The main meal a box or own plate goes with: its add-on main, the main it links to, or the main its name says. */
function mainOf(s: OutlineSlot, mains: OutlineSlot[]): OutlineSlot | null {
  if (s.addon_of) return mains.find((m) => same(m.name, s.addon_of)) ?? null;
  const linked = (s.templates ?? []).flatMap((t) => t.parts).find(isLinkedPart);
  if (linked) { const m = mains.find((x) => same(x.name, linked.from)); if (m) return m; }
  return mains.find((m) => new RegExp(`\\b${norm(m.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(norm(s.name))) ?? null;
}

type Ctx = { slot: OutlineSlot; main: OutlineSlot; dishes: OutlineDish[]; swaps: OutlineRule[]; placed: Set<OutlineRule> };

/** A part in the family's words: their words for it, with their dishes of it when they have several; a swap on it after it. */
function partText(p: TemplatePart, c: Ctx): string {
  let text: string;
  if (isLinkedPart(p)) {
    text = !p.kind ? (same(p.from, c.main.name) ? "the same" : `the same as ${lower(p.from)}`) : `the ${lower(p.from)} ${lower(p.sub ?? p.kind)}`;
  } else if (isItemsPart(p)) {
    text = orList(p.items.map(lower));
  } else if (isKindPart(p)) {
    const theirs = p.dish ? [] : c.dishes.filter((d) => same(d.slot, c.slot.name) && same(d.kind, p.kind) && (!p.sub || same(d.sub, p.sub))).map((d) => lower(d.name));
    const words = p.dish ? lower(p.dish) : p.words?.trim() || lower(p.sub ? `${p.sub} ${p.kind}` : p.kind);
    if (theirs.length >= 2) {
      const named = theirs.length > NAMES_MAX ? [...theirs.slice(0, NAMES_MAX), "others"] : theirs;
      text = `${/^(one|a|an|some|any|two|three|\d)\b/i.test(words) ? words : `one ${words}`} (${orList(named)})`;
    } else text = words;
  } else text = "";
  const swap = c.swaps.filter((r) => r.gives && (r.targets ?? []).some((t) => (isKindPart(p) && (t.type === "kind" || t.type === "sub") && same(t.kind, p.kind))
    || (t.type === "item" && (isItemsPart(p) ? p.items.some((i) => same(i, t.item)) : isKindPart(p) && (same(p.dish, t.item) || same(t.kind, p.kind))))));
  swap.forEach((r) => c.placed.add(r));
  return swap.length ? `${text} (${swap.map((r) => `${r.who ?? "everyone"}: ${lower(targetText(r.gives!))}`).join("; ")})` : text;
}

function templateText(t: MealTemplate, c: Ctx): string {
  const [first, ...rest] = t.parts;
  if (first && isLinkedPart(first) && !first.kind && rest.length) return `${partText(first, c)}, with ${andList(rest.map((p) => partText(p, c)))}`;
  return partsList(t.parts.map((p) => partText(p, c)).filter(Boolean));
}

/** A group of shapes (the usual ones, or those of the same days): plain dishes alone flatten into "one of a, b or c". */
function groupText(ts: MealTemplate[], c: Ctx): string {
  const single = ts.every((t) => t.parts.length === 1 && isItemsPart(t.parts[0]) && !c.swaps.some((r) => (r.targets ?? []).some((x) => x.type === "item" && (t.parts[0] as { items: string[] }).items.some((i) => same(i, x.item)))));
  if (single && ts.length > 1) {
    const names = ts.flatMap((t) => (t.parts[0] as { items: string[] }).items.map(lower));
    return names.length >= 3 ? `one of ${orList(names)}` : orList(names);
  }
  return ts.map((t) => templateText(t, c)).filter(Boolean).join(", or ");
}

/** A meal's own shape: its usual shapes, the ones kept to days, or its saved dishes when no shape was read yet. */
function shapeText(s: OutlineSlot, c: Ctx): string {
  const ts = s.templates ?? [];
  if (!ts.length) {
    const names = c.dishes.filter((d) => same(d.slot, s.name)).map((d) => lower(d.name));
    return names.length >= 3 ? `one of ${orList(names.slice(0, NAMES_MAX))}` : orList(names);
  }
  const usual = ts.filter((t) => everyDay(t.days));
  const byDays = new Map<string, MealTemplate[]>();
  for (const t of ts.filter((x) => !everyDay(x.days))) { const k = ordered(t.days).join(); byDays.set(k, [...(byDays.get(k) ?? []), t]); }
  return [usual.length ? groupText(usual, c) : "", ...[...byDays.entries()].map(([days, group]) => `${daysShort(days.split(","))}: ${groupText(group, c)}`)]
    .filter(Boolean).join("; ");
}

/** A box's or own plate's name beside its meal: the meal's word dropped ("Agastya's breakfast box" is "Agastya's box"). */
const besideName = (s: OutlineSlot, main: OutlineSlot) => s.name.replace(new RegExp(`\\s*\\b${main.name}\\b`, "i"), "").replace(/\s+/g, " ").trim() || s.name;
const isBox = (s: OutlineSlot) => /\b(box|tiffin|dabba)\b/i.test(s.name);
const whoOf = (s: OutlineSlot) => (s.usual_people.length ? andList(s.usual_people) : s.name.replace(/'s\b.*$/i, ""));

function mealLine(main: OutlineSlot, beside: OutlineSlot[], input: OutlineInput, swaps: OutlineRule[], placed: Set<OutlineRule>): string {
  const ctx = (slot: OutlineSlot): Ctx => ({ slot, main, dishes: input.dishes, placed, swaps: swaps.filter((r) => !r.slots?.length || r.slots.some((x) => same(x, slot.name) || same(x, main.name))) });
  const own = shapeText(main, ctx(main));
  // The days the meal is not cooked, with the own plates kept to those days ("Sunday ordered in (oats for dad and Agastya)").
  const skips = new Map<string, string[]>();
  for (const d of main.skip_days) skips.set(d.skip, [...(skips.get(d.skip) ?? []), d.day]);
  const skipDays = main.skip_days.map((d) => d.day);
  const onSkip = beside.filter((s) => !isBox(s) && s.days.length && ordered(s.days).every((d) => skipDays.includes(d)));
  const skipText = [...skips.entries()].map(([skip, days]) => {
    const plates = onSkip.filter((s) => ordered(s.days).some((d) => days.includes(d)));
    const byText = new Map<string, string[]>();
    for (const s of plates) { const t = shapeText(s, ctx(s)); if (t) byText.set(t, [...(byText.get(t) ?? []), whoOf(s)]); }
    const extra = [...byText.entries()].map(([t, who]) => `${t} for ${andList(who)}`);
    return `${daysLong(days)} ${skip === "eaten_out" ? "eaten out" : "ordered in"}${extra.length ? ` (${extra.join("; ")})` : ""}`;
  });
  const head = [own, ...skipText].filter(Boolean).join("; ");
  const rest = beside.filter((s) => !onSkip.includes(s)).map((s) => {
    const t = shapeText(s, ctx(s));
    if (!t) return "";
    const days = everyDay(s.days) ? "" : isBox(s) && isWeekdays(s.days) ? " (school days)" : ` (${andList(ordered(s.days))})`;
    return `${besideName(s, main)}${days}: ${t}.`;
  }).filter(Boolean);
  if (!head && !rest.length) return "";
  return [`${main.name}: ${head || "as you have it"}.`, ...rest].join(" ");
}

/** The kinds of rule a family reads as "something special": what someone eats or doesn't, an allergy, a fast. */
const SPECIAL = new Set(["veg", "egg", "no_eggs", "avoid", "only", "fasting", "require", "swap"]);

/** The outline's text: one line a main meal, then the special lines; "" when nothing is saved. */
export function outlineText(input: OutlineInput): string {
  const mains = input.slots.filter((s) => s.kind === "main");
  const others = input.slots.filter((s) => s.kind !== "main");
  const placed = new Set<OutlineRule>();
  const swaps = input.rules.filter((r) => r.what === "swap" && r.gives && r.targets?.length);
  const lines: string[] = [];
  const left = new Set(others);
  for (const m of mains) {
    const beside = others.filter((s) => mainOf(s, mains) === m);
    beside.forEach((s) => left.delete(s));
    const line = mealLine(m, beside, input, swaps, placed);
    if (line) lines.push(line);
  }
  for (const s of left) {
    const t = shapeText(s, { slot: s, main: s, dishes: input.dishes, swaps: [], placed });
    if (t) lines.push(`${s.name}: ${t}.`);
  }
  // A swap that found its part is said there; the rest of the special lines come after the meals, each once.
  const body = lines.join("\n");
  const special = [...new Set(input.rules.filter((r) => SPECIAL.has(r.what) && !placed.has(r)).map((r) => {
    const said = ruleSaid({ ...r, items: r.items ?? null, to: r.to ?? null }).replace(/[.\s]+$/, "");
    return `${r.who && !/^(house|everyone)$/i.test(r.who) ? r.who : "everyone"}${r.who && !/^(house|everyone)$/i.test(r.who) ? ":" : ""} ${said}`;
  }))];
  return [body, special.length ? `Also: ${special.join("; ")}.` : ""].filter(Boolean).join("\n");
}

/** The message to send: the outline, then its question (after a correction: "Is this right now?"). */
export function outlineMessage(text: string, updated: boolean): string {
  return [text, updated ? OUTLINE_UPDATED_ASK : OUTLINE_ASK].filter(Boolean).join("\n");
}

/** The outline from the saved rows: the active slots, the family's own dishes (never the planner's suggestions), the rules. */
export function readOutline(db: Db): string {
  const dishes = listLibrary(db).filter((d) => d.origin !== "planner_suggested" && !d.suggested);
  return outlineText({ slots: listSlots(db).filter((s) => s.active !== false), dishes, rules: listRules(db) });
}
