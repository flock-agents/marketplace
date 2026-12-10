// Line-level read eval: each build-set entry (evals/families/shapes.ts) is read on its own, from the one family line that says
// it, with the K lines before it as the recent chat, on a household holding only the family's people (plus the slots the entry
// needs). The read and its verify pass run as the product runs them (the tell op of the test kit), each setting N times, and
// each entry is scored with the build set's own scorer. Whole-chat replays (replay-read --lines) move 4-5 points run to run;
// one line at a time, the spread of a setting is its own.
//
//   bun scripts/read-lines.ts --map <local map.json> --scripts <dir> [--runs 3] [--temp 0|0.4|both] [--prod-tiers]
//     [--balanced <openrouter id>] [--fast <openrouter id>] [--budget 4] [--out <file.json>] [--only 1,5] [--dump <dir>]
//
//   bun scripts/read-lines.ts --set <held-out.json> [--runs 3] [--temp 0.4] [--prod-tiers] ...   (an external set instead of the map)
// The map and the scripts are local (the families' lines never enter the repo). The map:
//   { k?: 6, families: { A: { script: "a-script.json", base: "<saved household.json>", ids: { child: "<node id>", ... } } },
//     entries: [{ i: <BUILD_SET index>, src: <the line that says it>, slots?: [{ name, fill? }] }] }
// `base`: a household saved by an earlier replay; only its people (needs cleared) and its main meal slots (no fill) are kept.
// `slots`: slots the entry depends on (a fill said over several lines: the earlier lines' part is saved first).
// Only the entries' anonymised `about`, kinds and line numbers are printed, never a line's words.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { boot } from "../server/testkit";
import type { ModelRequest } from "../server/model";
import type { Household, Need, RoutineMeal, Shape, SlotFill } from "../server/core/types";
import { appModel, DEFAULT_UPSTREAM, pool, type CallRow } from "../evals/lib/model";
import { BUILD_SET, scoreShapes, type BuildCase } from "../evals/families/shapes";

export type MapEntry = { i: number; src: number; slots?: { name: string; fill?: SlotFill }[] };
export type LinesMap = { k?: number; families: Record<string, { script: string; base: string; ids: Record<string, string> }>; entries: MapEntry[] };
export type Script = { family: string; people: Record<string, string>; lines: { phone: string; text: string; src: number }[] };

/** An external set (a held-out test set kept outside the repo): each item is one made-up household, the chat before its target
 *  line, the line, and the expectations (BuildCase) that line must meet. `orig`: the build-set entry each case rewords (any number). */
export type SetItem = { id: string; people: { id: string; name: string; parent?: string | null }[]; chatters: string[]; ids: Record<string, string>;
  slots?: { name: string; fill?: SlotFill }[]; context: { who: string; text: string }[]; line: { who: string; text: string };
  cases: { orig?: number; case: BuildCase }[];
  /** Needs saved before the line (a rule the line changes); each on its node, with `hard` false unless given. */
  needs?: { node: string; need: { id: string; text: string; meals?: string[]; hard?: boolean; shape?: Shape } }[] };
export type ExternalSet = { k?: number; items: SetItem[] };

/** Pure: the flat list of an external set's cases (one number each) and, per item, the read to run: the script, the base household
 *  holding the item's people and its three main meals, the target line and the slots. */
export function setJobs(set: ExternalSet): { cases: BuildCase[]; origs: (number | undefined)[]; jobs: { key: string; ids: Record<string, string>; script: Script; base: Household; src: number; slots: MapEntry["slots"]; cases: number[]; needs?: SetItem["needs"] }[] } {
  const cases: BuildCase[] = [], origs: (number | undefined)[] = [];
  const jobs = set.items.map((it) => {
    const phone = (n: string) => `+${n}`;
    const lines = [...it.context, it.line].map((l, n) => ({ phone: phone(l.who), text: l.text, src: n }));
    const script: Script = { family: it.id, people: Object.fromEntries(it.chatters.map((n) => [phone(n), n])), lines };
    const node = (id: string, kind: string, name: string, parent: string | null) => ({ id, kind, name, parent, about: [], needs: [], presence: { usuallyHome: true, stays: [], away: [] } });
    const times: Record<string, string> = { Breakfast: "08:00", Lunch: "13:00", Dinner: "20:00" };
    const base = { tree: [node("household", "household", "Household", "household"), ...it.people.map((p) => node(p.id, "person", p.name, p.parent ?? "household"))],
      routine: { meals: Object.keys(times).map((name) => ({ id: name.toLowerCase(), name, time: times[name], usual: [], off: [], weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] })), where: [], cooks: [] } } as unknown as Household;
    const mine = it.cases.map((c) => { cases.push(c.case); origs.push(c.orig); return cases.length - 1; });
    return { key: it.id, ids: it.ids, script, base, src: lines.length - 1, slots: it.slots, cases: mine, needs: it.needs };
  });
  return { cases, origs, jobs };
}

/** Pure: whether a household meets one entry, with the scorer's own per-entry logic. */
export const entryPasses = (h: Household, c: BuildCase, ids: Record<string, string>): boolean => scoreShapes(h, [c], ids).pass === 1;

/** Pure: entries read from the same line on the same starting household share one read per run. */
export function groupEntries(map: LinesMap, set: readonly BuildCase[] = BUILD_SET): { key: string; family: string; src: number; slots: MapEntry["slots"]; cases: number[] }[] {
  const groups = new Map<string, { key: string; family: string; src: number; slots: MapEntry["slots"]; cases: number[] }>();
  for (const e of map.entries) {
    const c = set[e.i];
    if (!c) throw new Error(`no build-set entry ${e.i}`);
    const key = `${c.family}:${e.src}:${JSON.stringify(e.slots ?? [])}`;
    const g = groups.get(key) ?? { key, family: c.family, src: e.src, slots: e.slots, cases: [] };
    g.cases.push(e.i);
    groups.set(key, g);
  }
  return [...groups.values()];
}

/** One setting's results: for each run, the entries (BUILD_SET index) that passed, and the run's cost. */
export type Setting = { name: string; runs: { pass: Set<number>; cost: number; calls: number; failed: number }[] };
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const f1 = (x: number) => x.toFixed(1);

/** Pure: the markdown table (entry, kind, line, passes per run per setting) and the totals. */
export function buildTable(entries: { i: number; src: number | string }[], settings: Setting[], set: readonly BuildCase[] = BUILD_SET): string {
  const head = ["#", "entry", "kind", "line", ...settings.map((s) => `${s.name} (${s.runs.length} runs)`)];
  const rows = entries.map((e) => [String(e.i), `${set[e.i].family}: ${set[e.i].about}`, set[e.i].kind, String(e.src),
    ...settings.map((s) => `${s.runs.filter((r) => r.pass.has(e.i)).length}/${s.runs.length} ${s.runs.map((r) => (r.pass.has(e.i) ? "+" : "-")).join("")}`)]);
  const kinds = [...new Set(entries.map((e) => set[e.i].kind))];
  const total = (s: Setting, kind?: string) => s.runs.map((r) => entries.filter((e) => (!kind || set[e.i].kind === kind) && r.pass.has(e.i)).length);
  const summary = settings.map((s) => {
    const t = total(s);
    return [`- ${s.name}: mean ${f1(mean(t))} / ${entries.length}, runs ${t.join(", ")} (range ${Math.min(...t)}–${Math.max(...t)})`,
      ...kinds.map((k) => `  - ${k}: mean ${f1(mean(total(s, k)))} / ${entries.filter((e) => set[e.i].kind === k).length} (runs ${total(s, k).join(", ")})`),
      `  - cost $${s.runs.reduce((a, r) => a + r.cost, 0).toFixed(3)} (runs ${s.runs.map((r) => `$${r.cost.toFixed(3)}`).join(", ")}), ${s.runs.reduce((a, r) => a + r.calls, 0)} calls, ${s.runs.reduce((a, r) => a + r.failed, 0)} failed`].join("\n");
  });
  const flaky = settings.map((s) => `- ${s.name}: ${entries.filter((e) => { const n = s.runs.filter((r) => r.pass.has(e.i)).length; return n > 0 && n < s.runs.length; }).length} entries pass in some runs and not others`);
  return [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`), "", ...summary, "", ...flaky].join("\n");
}

/** Pure: the starting household: the base's people with no needs, its main meals with no fill or usual words, and the slots given. */
export function startHousehold(fresh: Household, base: Household, slots: MapEntry["slots"] = []): Household {
  const main = base.routine.meals.filter((m) => /^(breakfast|lunch|dinner)$/i.test(m.name.trim())).map((m) => ({ ...m, usual: [], off: [], fill: undefined }) as RoutineMeal);
  const extra = slots.map((s) => {
    const had = base.routine.meals.find((m) => m.name.toLowerCase() === s.name.toLowerCase());
    return { ...(had ?? { id: s.name.toLowerCase().replace(/[^a-z]+/g, "-"), off: [] }), name: s.name, usual: [], fill: s.fill } as RoutineMeal;
  });
  return { ...fresh, tree: base.tree.map((n) => ({ ...n, needs: [] })), routine: { ...fresh.routine, meals: [...main, ...extra], where: [], cooks: [] } };
}

/** Pure: the household with the given needs saved on their nodes (as said earlier, so the line can change them). */
export function withNeeds(h: Household, needs: SetItem["needs"] = []): Household {
  const said = { quote: "", by: null, on: null };
  return { ...h, tree: h.tree.map((n) => ({ ...n, needs: [...n.needs, ...needs.filter((x) => x.node === n.id).map((x) => ({ meals: [], hard: false, scope: "plate", days: null, said, ...x.need }) as unknown as Need)] })) };
}

/** Read one line on its starting household through the product's tell (read, then verify when the read changed something). */
export async function readLine(o: { script: Script; base: Household; src: number; k: number; slots: MapEntry["slots"]; model: (req: ModelRequest) => Promise<unknown>; now: Date; needs?: SetItem["needs"] }): Promise<Household> {
  const dir = mkdtempSync(join(tmpdir(), "read-lines-"));
  try {
    const at = o.script.lines.findIndex((l) => l.src === o.src);
    if (at < 0) throw new Error(`no line ${o.src} in the ${o.script.family} script`);
    const who = (p: string) => o.script.people[p] ?? p;
    // Only the read and its verify reach the model; anything else the tell asks (setup questions, a plan) is refused.
    const model = async (req: ModelRequest) => (req.purpose === "read" || req.purpose === "verify" ? o.model(req) : { ok: false, code: "unavailable", message: "line eval: read only" });
    const facts = { "household.people": Object.values(o.script.people).map((name, i) => (i === 0 ? { name, relation: "self" } : { name })) };
    const k = await boot({ dataDir: dir, model: model as never, now: () => o.now, household: async () => facts });
    const s = k.planner.week.households.load();
    const stamp = new Date(o.now.getTime() - 60_000).toISOString();
    const recent = o.script.lines.slice(Math.max(0, at - o.k), at).map((l, n) => ({ id: `r${n}`, who: who(l.phone), text: l.text, at: stamp }));
    k.planner.week.households.save({ ...s, household: withNeeds(startHousehold(s.household, o.base, o.slots), o.needs), setup: { ...s.setup, chat: recent } }, "test");
    const line = o.script.lines[at];
    await k.op("tell", { lines: [{ id: `f${at}`, who: who(line.phone), text: line.text }], butler: "Butler" });
    return k.planner.week.households.load().household;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const runs = Number(arg("runs") ?? 3), budget = Number(arg("budget") ?? 4);
  const temps = arg("temp") === "both" || !arg("temp") ? [0.4, 0] : [Number(arg("temp"))];
  const only = arg("only")?.split(",").map(Number);
  // What to read: the build set through the private map and scripts, or an external set (--set) with its own households and lines.
  type Job = { family: string; src: number | string; cases: number[]; ids: Record<string, string>; read: (model: (req: ModelRequest) => Promise<unknown>) => Promise<Household> };
  const now = new Date(arg("today") ?? "2026-12-01T10:00:00");
  let cases: readonly BuildCase[] = BUILD_SET, jobs: Job[], entries: { i: number; src: number | string }[];
  if (arg("set")) {
    const raw = JSON.parse(readFileSync(arg("set")!, "utf8")) as ExternalSet, ext = setJobs(raw), k = raw.k ?? 6;
    cases = ext.cases;
    jobs = ext.jobs.map((j, n) => ({ family: j.key, src: n, cases: j.cases, ids: j.ids, read: (model) => readLine({ script: j.script, base: j.base, src: j.src, k, slots: j.slots, model, now, needs: j.needs }) }));
    entries = jobs.flatMap((j) => j.cases.map((i) => ({ i, src: j.family })));
  } else {
    const map = JSON.parse(readFileSync(arg("map") ?? "", "utf8")) as LinesMap, dir = arg("scripts") ?? ".", k = map.k ?? 6;
    const scripts = Object.fromEntries(Object.entries(map.families).map(([f, x]) => [f, JSON.parse(readFileSync(join(dir, x.script), "utf8")) as Script]));
    const bases = Object.fromEntries(Object.entries(map.families).map(([f, x]) => [f, JSON.parse(readFileSync(x.base, "utf8")) as Household]));
    jobs = groupEntries(map).map((g) => ({ family: g.family, src: g.src, cases: g.cases, ids: map.families[g.family].ids,
      read: (model) => readLine({ script: scripts[g.family], base: bases[g.family], src: g.src, k, slots: g.slots, model, now }) }));
    entries = map.entries.map((e) => ({ i: e.i, src: e.src }));
  }
  jobs = jobs.filter((g) => !only || g.cases.some((i) => only.includes(i)));
  let spent = 0;
  const settings: Setting[] = [];
  for (const t of temps) {
    const setting: Setting = { name: `temp ${t}`, runs: [] };
    settings.push(setting);
    for (let r = 0; r < runs; r++) {
      if (spent > budget) { console.error(`budget $${budget} passed ($${spent.toFixed(3)}): stopping`); break; }
      const rows: CallRow[] = [];
      const model = appModel({ upstream: { balanced: arg("balanced") ?? DEFAULT_UPSTREAM, fast: arg("fast") ?? arg("balanced") ?? DEFAULT_UPSTREAM },
        prodTiers: process.argv.includes("--prod-tiers"), temperatureFor: (req) => (req.purpose === "read" || req.purpose === "verify" ? t : undefined),
        sink: { push: (x: CallRow) => rows.push(x) }, onFail: (_q, x) => console.error(`[call failed] ${x.code}: ${x.message.slice(0, 200)}`) });
      const pass = new Set<number>();
      await pool(jobs, 6, async (g) => {
        let h: Household;
        try { h = await g.read(model); }
        catch (e) { console.error(`[line ${g.family}:${g.src}] ${String(e).slice(0, 200)}`); return; }
        if (arg("dump")) writeFileSync(join(arg("dump")!, `${g.family}-${g.src}-t${t}-r${r + 1}.json`), JSON.stringify(h, null, 1));
        for (const i of g.cases) if (entryPasses(h, cases[i], g.ids)) pass.add(i);
      });
      const cost = rows.reduce((a, x) => a + x.cost, 0);
      spent += cost;
      setting.runs.push({ pass, cost, calls: rows.length, failed: rows.filter((x) => !x.ok).length });
      console.log(`${setting.name} run ${r + 1}: ${pass.size} / ${entries.length}, ${rows.length} calls, $${cost.toFixed(3)} (spent $${spent.toFixed(3)})`);
    }
  }
  const table = buildTable([...entries].sort((a, b) => a.i - b.i), settings, cases);
  console.log(`\n${table}`);
  if (arg("out")) writeFileSync(arg("out")!, JSON.stringify({ settings: settings.map((s) => ({ ...s, runs: s.runs.map((r) => ({ ...r, pass: [...r.pass] })) })), table }, null, 1));
}
