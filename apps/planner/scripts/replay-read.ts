// Extraction replay: the real setup and feedback lines of the families go through the read step only (update, one family line
// at a time with the Butler lines before it; no plan, no score), and the saved household is checked against the facts each
// family said. Report only: the checks below are the eval's own reading of the household, never the app's.
//
//   bun scripts/replay-read.ts [--family manish,owner] [--today 2026-12-01T10:00:00] [--balanced <openrouter id>] [--fast <openrouter id>] [--prod-tiers] [--out <dir>]
//   bun scripts/replay-read.ts --check-db <app.db> --family manish      (check a saved household, e.g. an eval home's)
//   bun scripts/replay-read.ts --lines <local script.json> [--balanced <id>] [--set A|B|C --ids child=son,...]    (a family whose lines are not
//     in the repo: the script is {family, people: {phone: name}, lines: [{phone, text, src}]}; every shape and fill the read saves is
//     printed next to its line number (src), never the line's words; with --ids the build set (evals/families/shapes.ts) is scored)
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { boot } from "../server/testkit";
import type { ModelCall, ModelRequest } from "../server/model";
import { askWith } from "../server/core/ask";
import { verifyStep } from "../server/core/read";
import { appModel, DEFAULT_UPSTREAM, type CallRow } from "../evals/lib/model";
import { conversation, type Line } from "../server/core/fakeModel.fixture";
import type { Household, PlannedMeal, TreeNode } from "../server/core/types";
import { changesAnything, type Changes } from "../server/core/edits";
import { BUILD_SET, scoreShapes } from "../evals/families/shapes";

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };

/** Each family's lines: the real runs' setup and feedback, in order (the Butler line before each family line is kept). */
const pick = (name: string, idx: number[]): Line[] => { const c = conversation(name); return idx.flatMap((i) => (i > 0 && c[i - 1].who === "Butler" ? [c[i - 1], c[i]] : [c[i]])); };
export const LINES: Record<string, () => Line[]> = {
  manish: () => [...pick("shiva-v5-5", [2, 4, 6, 8, 10]), ...pick("shiva-exp25", [10, 12, 14, 20]), ...pick("shiva-v5-5", [13, 17])],
  owner: () => [...pick("owner-v5-4", [2, 4, 6, 8, 10]), ...pick("owner-exp25", [12, 17]), ...pick("owner-v5-4", [13, 16])],
  museglow: () => conversation("museglow-2dec"),
};
/** The plan a family was shown, saved once the Butler line that showed it has gone by (the read sees planned meals, as it did live).
 *  Only the read and its check reach the model in this replay: planning answers fail, so the plan stays as shown. */
const cooked = (date: string, meal: string, dishes: string[]): PlannedMeal => ({ date, meal, status: "cook", dishes, plates: [{ who: "household", dishes }] });
const LUNCH = ["Steamed rice", "Boiled eggs", "Cucumber and carrot salad"];
const SHOWN: Record<string, { after: RegExp; meals: PlannedMeal[] }> = {
  museglow: { after: /^Thursday to Saturday is planned/, meals: [
    cooked("2026-12-03", "Breakfast", ["Poha"]), cooked("2026-12-03", "Lunch", [...LUNCH, "Mixed vegetable sambar", "Beans poriyal", "Beans and cheese paratha roll", "Banana"]),
    cooked("2026-12-03", "Dinner", ["Phulka", "Plain paratha", "Moong dal"]),
    cooked("2026-12-04", "Breakfast", ["Idli", "Coconut chutney"]), cooked("2026-12-04", "Lunch", [...LUNCH, "Mor kuzhambu", "Cabbage sabzi", "Cabbage and cheese paratha roll", "Apple slices"]),
    cooked("2026-12-04", "Dinner", ["Phulka", "Plain paratha", "Paneer butter masala"]),
    cooked("2026-12-05", "Breakfast", ["Dosa", "Coconut chutney"]), cooked("2026-12-05", "Lunch", ["Veg biryani", "Cucumber raita", "Boiled eggs", "Cucumber and carrot salad"]),
    cooked("2026-12-05", "Dinner", ["Phulka", "Plain paratha", "Matar masala"]),
  ] },
};
const FACTS_PEOPLE: Record<string, unknown> = {
  manish: { "household.people": [{ name: "Manish", relation: "self" }, { name: "Lata" }, { name: "Yash", age: 6 }, { name: "Appa", group: "elder" }], "household.help": [{ role: "cook", name: "Lakshmi" }] },
  owner: { "household.people": [{ name: "Yogesh", relation: "self" }, { name: "Kritika" }, { name: "Evani", group: "child" }], "household.help": [{ role: "cook" }] },
  museglow: { "household.people": [{ name: "Manish", relation: "self" }] },
};

// ── The eval's checks of a saved household ──
const text = (x: unknown) => JSON.stringify(x ?? "").toLowerCase();
const nodeOf = (h: Household, re: RegExp): TreeNode | undefined => h.tree.find((n) => re.test(n.name.toLowerCase()));
const needsText = (n: TreeNode | undefined) => text(n?.needs.map((x) => x.text));
const slot = (h: Household, re: RegExp) => h.routine.meals.find((m) => re.test(m.name.toLowerCase()));
const where = (h: Household, who: RegExp, meal: RegExp, place: string) => h.routine.where.some((w) =>
  (who.test(w.who.toLowerCase()) || who.test((h.tree.find((n) => n.id === w.who)?.name ?? "").toLowerCase())) && meal.test(w.meal.toLowerCase()) && w.where === place);
const visit = (h: Household, at: RegExp, meals: RegExp) => h.routine.cooks.some((c) => at.test(c.at ?? "") && meals.test(text(c.meals)));
const anywhere = (h: Household, re: RegExp) => re.test(text(h));
/** One family line as replayed: the read's answer, the check's corrections (null when it did not run) and the household before. */
type Step = { line: string; chat: { who: string; text: string }[]; read: Record<string, any>; verify: Changes | null; before: Household;
  /** The check called on this line directly, whether or not the tell ran it (see VERIFY_AT). */ direct?: Changes | null };
type Check = [string, (h: Household, s: Step[]) => boolean];
const stepOf = (s: Step[], re: RegExp, last = false) => { const all = s.filter((x) => re.test(x.line)); const x = last ? all.at(-1) : all[0]; if (!x) throw new Error(`no line ${re}`); return x; };
/** What the read wrote, without its empty lists (the model sends empty skeletons; this check is about what it said). */
const pruned = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.length ? v : undefined;
  if (!v || typeof v !== "object") return v ?? undefined;
  const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, pruned(x)]).filter(([, x]) => x !== undefined));
  return Object.keys(o).length ? o : undefined;
};
const readChanges = (x: Step): Changes => pruned({ tree: x.read.tree, routine: x.read.routine, needs: x.read.needs, weights: x.read.weights, bars: x.read.bars }) as Changes ?? {};
const nothingChanged = (x: Step) => !changesAnything(readChanges(x), x.before) && !(x.read.touches ?? []).length;
const newNeeds = (x: Step) => [...(x.read.needs?.upsert ?? []), ...(x.verify?.needs?.upsert ?? [])];
const SHOPPING = /milk|sprite|pomegranate|chips|doritos|coke|bingo|arbi|toothpaste|ketchup|peanut butter|odomos/;
/** The most needs one node holds for dinner on a weekday (its days or its words name the day). */
const dinnerNeeds = (h: Household, day: RegExp) => Math.max(0, ...h.tree.map((n) => n.needs.filter((x) =>
  (!x.meals.length || x.meals.some((m) => /dinner/i.test(m))) && (day.test(x.days ?? "") || day.test(x.text))).length));
export const CHECKS: Record<string, Check[]> = {
  manish: [
    ['Lata (the wife) is saved with the id "wife"', (h) => nodeOf(h, /lata/)?.id === "wife"],
    ["people: Manish, Lata, Yash, Appa", (h) => ["manish", "lata", "yash", "appa"].every((n) => nodeOf(h, new RegExp(n)))],
    ["vegetarian, no eggs (household)", (h) => /veg/.test(needsText(nodeOf(h, /household/))) && /egg/.test(needsText(nodeOf(h, /household/)))],
    ["no mushrooms (household)", (h) => /mushroom/.test(needsText(nodeOf(h, /household/)))],
    ["Appa diabetic: no sugar, less salt, millets", (h) => ["diabet", "sugar", "salt", "millet"].every((w) => needsText(nodeOf(h, /appa/)).includes(w))],
    ["Appa Thursday fast and a light dinner", (h) => /thursday/.test(needsText(nodeOf(h, /appa/))) && /light/.test(needsText(nodeOf(h, /appa/)))],
    ["Appa: two phulkas, no rice at night", (h) => /phulka/.test(needsText(nodeOf(h, /appa/))) && /rice/.test(needsText(nodeOf(h, /appa/)))],
    ["Yash is 6", (h) => /6/.test(text(nodeOf(h, /yash/)?.about)) || /6/.test(needsText(nodeOf(h, /yash/)))],
    ["Yash nut-free, less spicy tiffin", (h) => /nut/.test(needsText(nodeOf(h, /yash/))) && /spic/.test(needsText(nodeOf(h, /yash/)))],
    ["Yash's tiffin Mon-Fri (packed lunch)", (h) => h.routine.where.some((w) => /yash/.test(`${w.who} ${h.tree.find((n) => n.id === w.who)?.name ?? ""}`.toLowerCase()) && /lunch/i.test(w.meal) && w.where === "packed" && !w.weekdays?.includes("Sat"))],
    ["Manish and Lata lunch boxes", (h) => where(h, /manish/, /lunch/, "packed") && where(h, /lata/, /lunch/, "packed")],
    ["Appa lunch at home", (h) => where(h, /appa/, /lunch/, "home")],
    ["Lakshmi 7:30 for breakfast and lunch", (h) => visit(h, /07:30|7:30/, /breakfast.*lunch|lunch.*breakfast/)],
    ["Lakshmi about an hour in the morning", (h) => h.routine.cooks.some((c) => /7:30/.test(c.at ?? "") && /hour/.test(text(c.time)))],
    ["Lakshmi 6 pm for dinner", (h) => visit(h, /18:00|6/, /dinner/)],
    ["Sunday: Lata cooks", (h) => h.routine.cooks.some((c) => /lata/i.test(c.cook) && /sun/i.test(c.days))],
    ["Sunday lunch eaten out", (h) => !!slot(h, /^lunch$/)?.off?.some((o) => o.how === "eat_out" && o.weekdays?.includes("Sun"))],
    ["Saturday dinner ordered in", (h) => !!slot(h, /^dinner$/)?.off?.some((o) => o.how === "order_in" && o.weekdays?.includes("Sat"))],
    ["rajma about twice a week", (h) => anywhere(h, /rajma[^"]*twice|twice[^"]*rajma/)],
    ["bisi bele bath on Saturday", (h) => anywhere(h, /bisi bele/)],
    ["parathas at weekends", (h) => anywhere(h, /paratha[^"]*weekend|weekend[^"]*paratha/)],
    ["curd rice for Yash when tired", (h) => /curd rice/.test(needsText(nodeOf(h, /yash/))) || anywhere(h, /curd rice[^"]*tired/)],
  ],
  owner: [
    ["people: Yogesh, Kritika, Evani", (h) => ["yogesh", "kritika", "evani"].every((n) => nodeOf(h, new RegExp(n)))],
    ["vegetarian, eggs fine (household)", (h) => /veg/.test(needsText(nodeOf(h, /household/))) && /egg/.test(needsText(nodeOf(h, /household/)))],
    ["Yogesh lunch at home", (h) => where(h, /yogesh/, /lunch/, "home")],
    ["Kritika's office tiffin", (h) => where(h, /kritika/, /lunch/, "packed")],
    ["Evani's breakfast tiffin", (h) => where(h, /evani/, /breakfast/, "packed")],
    ["Evani's lunch at daycare", (h) => where(h, /evani/, /lunch/, "out")],
    ["cook at 6 for breakfast and lunch", (h) => visit(h, /06:00|6/, /breakfast.*lunch|lunch.*breakfast/)],
    ["cook 5 to 6:30 for dinner", (h) => visit(h, /17|5/, /dinner/)],
    ["lunch: roti and one sabzi, no dal", (h) => anywhere(h, /one sabzi/) && anywhere(h, /no dal|dal at lunch/)],
    ["eggs often at breakfast", (h) => /egg/.test(text(slot(h, /breakfast/)?.usual))],
    ["rice once a week", (h) => anywhere(h, /rice[^"]*once a week|once a week[^"]*rice/)],
    ["dosa or uttapam weekly", (h) => anywhere(h, /dosa|uttapam/)],
    ["low oil, high protein for Yogesh and Kritika", (h) => ["yogesh", "kritika"].every((n) => /protein/.test(needsText(nodeOf(h, new RegExp(n))))) || h.tree.some((g) => g.kind === "group" && /protein/.test(needsText(g)))],
    ["extra ghee for Evani", (h) => /ghee/.test(needsText(nodeOf(h, /evani/)))],
    ["parents 11 to 20 Dec", (h) => !!nodeOf(h, /parent/)?.presence.stays?.some((s) => s.from === "2026-12-11" && s.to === "2026-12-20")],
    ["no eggs for everyone while parents stay", (h) => !!nodeOf(h, /parent/)?.needs.some((x) => x.everyone && /egg/.test(x.text.toLowerCase()))],
  ],
  museglow: [
    ['Lata (the wife) is saved with the id "wife"', (h) => nodeOf(h, /lata/)?.id === "wife"],
    ["the three approvals read as plan_ok", (_h, s) => [/This looks good/, /Looks good to go/, /The meal plan is good/].every((re) => stepOf(s, re).read.plan_ok === true)],
    ['"till next Saturday" gives plan_range 2026-12-03 to 2026-12-12', (_h, s) => { const r = stepOf(s, /next Saturday instead/).read.plan_range; return r?.from === "2026-12-03" && r?.to === "2026-12-12"; }],
    ["school, class and WhatsApp lines change nothing", (_h, s) => [stepOf(s, /setup the school reminders/), stepOf(s, /\] School app$/), stepOf(s, /myclassboard/), stepOf(s, /\] Sure$/),
      stepOf(s, /\] Done$/), stepOf(s, /Skating class/), stepOf(s, /\] Whatsapp$/), stepOf(s, /\] Yes$/, true)].every(nothingChanged)],
    ["the Zepto summary gives no need", (h, s) => !newNeeds(stepOf(s, /low stock reminders/)).length && !h.tree.some((n) => n.needs.some((x) => SHOPPING.test(x.text.toLowerCase())))],
    ["Friday and Saturday dinner: at most one need each, or one clash question (and Saturday's kept)", (h, s) => dinnerNeeds(h, /\bfri(day)?s?\b/i) <= 1 && dinnerNeeds(h, /\bsat(urday)?s?\b/i) <= 1
      && (dinnerNeeds(h, /\bsat(urday)?s?\b/i) === 1 || s.some((x) => /saturday dinner/i.test(x.read.question ?? "")))],
    ["the Saturday dinner answer changes no need of another meal", (_h, s) => newNeeds(stepOf(s, /On Saturdays it should be something different/)).every((n) => (n.meals ?? []).some((m) => /dinner/i.test(m)))],
    ['"We will decide it on Saturday": plan_ok, no need', (_h, s) => { const x = stepOf(s, /decide it on Saturday/); return x.read.plan_ok === true && !newNeeds(x).length && !changesAnything(readChanges(x), x.before); }],
    ['"We will decide it on Saturday": verify, called on it, removes nothing', (_h, s) => { const v = stepOf(s, /decide it on Saturday/).direct; return !!v && !v.needs?.remove?.length && !Object.values(v.routine ?? {}).some((l) => (l as { remove?: string[] })?.remove?.length); }],
  ],
};
/** The lines the check is also called on directly, with the household before them and what the read saved from them: the tell
 *  runs it only when the read changed something, so a check there would pass by not running. */
const VERIFY_AT: Record<string, RegExp[]> = { museglow: [/decide it on Saturday/] };
/** Report only (no pass or fail): needs on one node with the same meals and days, the shape of a need saved twice. */
const sameShape = (h: Household): string[] => h.tree.flatMap((n) => n.needs.filter((x, i, all) => all.findIndex((y) =>
  JSON.stringify([[...y.meals].map((m) => m.toLowerCase()).sort(), (y.days ?? "").toLowerCase()]) === JSON.stringify([[...x.meals].map((m) => m.toLowerCase()).sort(), (x.days ?? "").toLowerCase()])) !== i)
  .map((x) => `- ${n.name}: ${x.text} ${JSON.stringify({ meals: x.meals, days: x.days ?? null })}`));
export const checkTable = (family: string, h: Household, s: Step[] = []): string[] => (CHECKS[family] ?? []).map(([what, ok]) => `| ${what} | ${(() => { try { return ok(h, s) ? "yes" : "NO"; } catch { return "NO"; } })()} |`);

/** Every shape and slot fill saved, one line each (the build set's forms): "node [meals]: shape" and "slot Name: fill". */
export const formsSaved = (h: Household): string[] => [
  ...h.tree.flatMap((n) => n.needs.filter((x) => x.shape).map((x) => `${n.id} ${JSON.stringify(x.meals)}: ${JSON.stringify(x.shape)}`)),
  ...h.routine.meals.filter((m) => m.fill || m.planned === false).map((m) => `slot ${m.name}${m.planned === false ? " (not planned)" : ""}: ${JSON.stringify(m.fill ?? {})}`),
];

/** Every saved need, one line each: whose, its words and its scope as the read set it. */
const needsSaved = (h: Household): string[] => h.tree.flatMap((n) => n.needs.map((x) => `- ${n.name}: ${x.text} ${JSON.stringify({ meals: x.meals, days: x.days ?? undefined,
  from: x.from ?? undefined, to: x.to ?? undefined, hard: x.hard, everyone: x.everyone, ...x as { scope?: string } }, ["meals", "days", "from", "to", "hard", "everyone", "scope"])}`));

/** Replay one family's lines through update; the household after each step and the checks at the end. */
export async function replayRead(family: string, o: { model: (req: ModelRequest) => Promise<unknown>; now: Date;
  /** A family whose lines are local (--lines): these lines, each one's number in the source (`src`), and the household facts they
   *  start from; the report then lists the shapes and fills each line saved, by that number. */ local?: { lines: Line[]; src: number[]; facts: unknown } }): Promise<{ report: string; household: Household }> {
  const dir = mkdtempSync(join(tmpdir(), "v5-read-"));
  let raw = "";
  let verified: Changes | null = null;
  const shown = SHOWN[family];
  const model = async (req: ModelRequest) => {
    if (shown && req.purpose !== "read" && req.purpose !== "verify") return { ok: false, code: "unavailable", message: "read replay: no planning" };
    const r = await o.model(req) as { ok: boolean; json?: unknown };
    if (req.purpose === "read") raw = JSON.stringify(r.json ?? r);
    if (req.purpose === "verify") verified = (r.json ?? null) as Changes | null;
    return r;
  };
  const k = await boot({ dataDir: dir, model: model as never, now: () => o.now, household: async () => o.local?.facts ?? FACTS_PEOPLE[family] });
  const lines = o.local?.lines ?? LINES[family]();
  const steps: string[] = [];
  const forms: string[] = [];
  const log: Step[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (shown && lines.slice(0, i).some((l) => l.who === "Butler" && shown.after.test(l.text)) && !k.planner.week.plans.list("2026-12-01", "2026-12-31").length) {
      k.planner.week.plans.save(shown.meals, "app");
      const s = k.planner.week.households.load();
      k.planner.week.households.save({ ...s, setup: { ...s.setup, firstPlan: { from: shown.meals[0].date, to: shown.meals.at(-1)!.date } } }, "test");
    }
    if (lines[i].who === "Butler") continue;
    const before = k.planner.week.households.load().household;
    raw = ""; verified = null;
    // Every Butler line since the family's last line goes with it, as Flock sends them (a question can come before a sign-in ask).
    let from = i; while (from > 0 && lines[from - 1].who === "Butler") from--;
    const chat = [...lines.slice(from, i).map((l, n) => ({ id: `b${from + n}`, who: "Butler", text: l.text })), { id: `f${i}`, who: lines[i].who, text: lines[i].text }];
    const r = await k.op("tell", { lines: chat, butler: "Butler" });
    const h = k.planner.week.households.load().household;
    if (o.local) { const was = new Set(formsSaved(before)); const now = formsSaved(h).filter((f) => !was.has(f)); forms.push(`- line ${o.local.src[i]}: ${now.length ? "" : "(nothing saved)"}`, ...now.map((f) => `  - ${f}`)); }
    log.push({ line: lines[i].text, chat, read: (() => { try { return JSON.parse(raw); } catch { return {}; } })(), verify: verified, before });
    steps.push(`### ${o.local ? `line ${o.local.src[i]}` : lines[i].text.slice(0, 120)}\n\n${r.not_read_yet ? "NOT READ\n" : ""}Read answer: \`${raw.slice(0, 3000)}\`${verified ? `\n\nVerify: \`${JSON.stringify(verified).slice(0, 2000)}\`` : ""}\n\n${(r.saved ?? []).map((x: string) => `- ${x}`).join("\n")}\n\n\`\`\`json\n${JSON.stringify({ tree: h.tree.map((n) => ({ name: n.name, about: n.about, needs: n.needs.map((x) => x.text), presence: n.presence })), routine: h.routine })}\n\`\`\``);
  }
  const household = k.planner.week.households.load().household;
  for (const re of VERIFY_AT[family] ?? []) for (const x of log.filter((x) => re.test(x.line))) {
    const v = await verifyStep(askWith(model as ModelCall), { lines: x.chat, saved: readChanges(x), household: x.before });
    x.direct = v.ok ? v.json : null;
    steps.push(`### Check called on: ${x.line.slice(0, 120)}\n\n\`${JSON.stringify(v.ok ? v.json : v).slice(0, 3000)}\``);
  }
  rmSync(dir, { recursive: true, force: true });
  const table = checkTable(family, household, log);
  const twice = sameShape(household);
  return { household, report: [`# ${family}: extraction`, "", `${table.filter((l) => l.includes("| yes |")).length} of ${table.length} facts saved`, "", "| fact | saved |", "|---|---|", ...table, "",
    ...(o.local ? ["## Shapes and fills saved, by line", "", ...forms, ""] : []), "## Shapes and fills in the end", "", ...formsSaved(household).map((f) => `- ${f}`), "",
    "## Needs as saved", "", ...needsSaved(household), "",
    `## Report only: needs on one node with the same meals and days (${twice.length})`, "", ...twice, "", "## Steps", "", ...steps, ""].join("\n") };
}

if (import.meta.main) {
  const families = (arg("family") ?? "manish,owner").split(",");
  const db = arg("check-db");
  const local = arg("lines");
  if (local) {
    const script = JSON.parse(readFileSync(local, "utf8")) as { family: string; people: Record<string, string>; lines: { phone: string; text: string; src: number }[] };
    const facts = { "household.people": Object.values(script.people).map((name, i) => (i === 0 ? { name, relation: "self" } : { name })) };
    const out = arg("out") ?? join(tmpdir(), `v5-read-${Date.now()}`);
    mkdirSync(out, { recursive: true });
    const rows: CallRow[] = [];
    const model = (req: ModelRequest) => appModel({ upstream: { balanced: arg("balanced") ?? DEFAULT_UPSTREAM, fast: arg("fast") ?? arg("balanced") ?? DEFAULT_UPSTREAM }, prodTiers: process.argv.includes("--prod-tiers"), sink: { push: (r: CallRow) => rows.push(r) },
      onFail: (_q, x) => console.error(`[read failed] ${x.code}: ${x.message.slice(0, 400)}`) })(req);
    const { report, household } = await replayRead(script.family, { model, now: new Date(arg("today") ?? "2026-12-01T10:00:00"),
      local: { lines: script.lines.map((l) => ({ who: script.people[l.phone] ?? l.phone, text: l.text })), src: script.lines.map((l) => l.src), facts } });
    const file = join(out, `${script.family}.md`);
    writeFileSync(file, report);
    writeFileSync(join(out, `${script.family}.household.json`), JSON.stringify(household, null, 1));
    console.log(`${script.family}: ${rows.length} calls, ${rows.filter((r) => !r.ok).length} failed, $${rows.reduce((a, r) => a + r.cost, 0).toFixed(3)}  ${file}`);
    console.log(report.split("## Shapes and fills saved, by line")[1]?.split("## Needs as saved")[0] ?? "");
    if (arg("ids")) {
      const sc = scoreShapes(household, BUILD_SET.filter((c) => !arg("set") || c.family === arg("set")), Object.fromEntries(arg("ids")!.split(",").filter(Boolean).map((x) => x.split("="))));
      console.log(`build set: ${sc.pass} of ${sc.pass + sc.fail.length}\n${sc.fail.map((f) => `- ${f.about}: got ${JSON.stringify(f.got)}`).join("\n")}`);
    }
  } else if (db) {
    const row = new Database(`file:${db}?immutable=1`, { readonly: true }).query("SELECT tree, routine FROM planner_household ORDER BY created_at DESC LIMIT 1").get() as { tree: string; routine: string };
    const h = { tree: JSON.parse(row.tree).map((n: TreeNode) => ({ ...n, needs: n.needs ?? [], about: n.about ?? [] })), routine: JSON.parse(row.routine), weights: {} } as Household;
    h.routine.where ??= []; h.routine.cooks ??= []; h.routine.meals ??= [];
    for (const f of families) console.log([`${f} (${db})`, "| fact | saved |", "|---|---|", ...checkTable(f, h)].join("\n"));
  } else {
    const out = arg("out") ?? join(tmpdir(), `v5-read-${Date.now()}`);
    mkdirSync(out, { recursive: true });
    for (const f of families) {
      const rows: CallRow[] = [];
      const model = (req: ModelRequest) => appModel({ upstream: { balanced: arg("balanced") ?? DEFAULT_UPSTREAM, fast: arg("fast") ?? arg("balanced") ?? DEFAULT_UPSTREAM }, prodTiers: process.argv.includes("--prod-tiers"), sink: { push: (r: CallRow) => rows.push(r) },
        onFail: (_q, x) => console.error(`[read failed] ${x.code}: ${x.message.slice(0, 400)}`) })(req);
      const { report } = await replayRead(f, { model, now: new Date(arg("today") ?? "2026-12-01T10:00:00") });
      writeFileSync(join(out, `${f}.md`), report);
      console.log(`${f}: ${report.split("\n")[2]} (${rows.length} calls, ${rows.filter((r) => !r.ok).length} failed, $${rows.reduce((a, r) => a + r.cost, 0).toFixed(3)})  ${join(out, `${f}.md`)}`);
      console.log(report.split("\n").filter((l) => l.startsWith("| ") && l.includes("NO")).join("\n"));
    }
  }
}
