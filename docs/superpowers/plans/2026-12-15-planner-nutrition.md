# Meal Planner nutrition per person: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each tracked person sees kcal, protein, carbs, fat and fibre per home meal and per day. A target they state is a
preference the planner's revise loop works toward through findings, without code ever changing the plan.

**Architecture:** Each dish's per-serving numbers are read once by a batched model call and kept on its `library` rows.
Every person has portion counts on their tree node (what the family said, for anyone; model defaults per kind for tracked people). Code (`core/nutrition.ts`) multiplies and adds up,
and turns target gaps into findings: guidance gaps go to the plan step and scorer only, firm gaps are handled like hard-rule
findings (sent to revise, counted when ranking rounds).

**Tech Stack:** Bun + TypeScript, Hono, Drizzle/SQLite (kit app), React (Week page), `bun:test`; evals via OpenRouter (`evals/lib/model.ts`).

**Spec:** `docs/specs/2026-12-15-planner-nutrition-design.md` (read it first).

All paths below are under `apps/planner/` unless they start with `docs/`.

## Global Constraints

- Code never changes a plan: no dish swapped, removed or added, no serving changed, by any code in this plan. Only the model's plan/revise output changes meals.
- Nothing new happens for a household where no person has `nutrition.on`: no model call, no prompt line, no message line, no page row (Review Focus 1).
- Only home meals count: plates `perPerson` gives for meals with `status: "cook"`. Away meals (`where: "out"`, `eat_out`, `order_in`, `skip`, `leftovers`) are not counted and never make a day partial.
- A dish with no numbers is `unknown` (never 0) and makes that person's day `partial`; a partial day gets no target finding.
- Nutrients, exactly: `kcal`, `protein_g`, `carbs_g`, `fat_g`, `fibre_g`.
- Portion kinds, exactly: `bread`, `rice`, `dal_curry`, `dry_sabzi`, `side`, `one_dish`, `pieces`, `drink`, `sweet`.
- Measures, exactly: `piece` (countable items only, no size), `bowl` 150 ml, `cup` 200 ml, `tbsp` 15 ml, `tsp` 5 ml. No plate, no glass (drinks are cups). Volume measures convert through ml in code; `piece` never converts.
- Target levels, exactly: `guidance` (default) and `firm`. Nothing is ever marked failed to the family; unfixed gaps are logged only.
- Fixed texts (messages.ts), word for word: offer `Great. Want me to track protein, carbs and calories for anyone?`; read-back `I've assumed {name} has {portions}. Tell me if that's off.`
- Tests: run only the named test files (`bun test server/core/nutrition.test.ts ...`). NEVER run the full test suite and NEVER run whole-project `tsc --noEmit` (it crashed the laptop); `tsc` on single files is fine.
- Version: bump `flock.app.json` version from `5.6.0-beta.2` to `5.7.0-beta.1` and add a CHANGELOG entry (Task 10).

## Review Focus

1. **A household with nobody tracked**: everything behaves exactly as today (same model calls, same prompts, same message). Test in Task 4 and Task 8.
2. **A dish planned in a revise round** has no numbers until the numbers read runs for that round; the gap must be computed after that read, not from "unknown". Test in Task 4.
3. **A group plate** (a group node with no person children, e.g. "Parents") is never tracked and never crashes the sums. Test in Task 1.
4. **A target on a person absent all day** (away, fasting): no plates → no finding, no partial noise. Test in Task 1.
5. **A family correction** ("our dal has paneer") must survive a later numbers read. Test in Task 2.

---

### Task 1: Pure nutrition math

**Files:**
- Create: `server/core/nutrition.ts`
- Test: `server/core/nutrition.test.ts`
- Modify: `server/core/types.ts` (TreeNode gets two optional fields)

**Interfaces:**
- Produces (in `nutrition.ts`):
  - `NUTRIENTS = ["kcal","protein_g","carbs_g","fat_g","fibre_g"] as const`; `type Nutrient`; `type Numbers = Record<Nutrient, number>`
  - `PORTION_KINDS` (the 9 kinds) ; `type PortionKind`
  - `MEASURES` + `type Measure`; `ML: Partial<Record<Measure, number>>` (bowl 150, cup 200, tbsp 15, tsp 5); `convert(count: number, from: Measure, to: Measure): number | null` (null when one is piece and they differ)
  - `type DishNumbers = { kind: PortionKind; unit: Measure; per: Numbers /* per one unit */; from: "model" | "family" }`
  - `type PersonNutrition = { on: boolean }`
  - `type Portion = { dish?: string; kind?: PortionKind; extra?: string; meal?: string | null; count: number; unit?: Measure; by: "model" | "family"; said?: Said }` (dish or kind, never both; `extra` only with `dish`)
  - `type NutritionTarget = { id: string; nutrient: Nutrient; min?: number | null; max?: number | null; level: "guidance" | "firm"; said: Said }`
  - `servingsOf(dish: string, numbers: DishNumbers, meal: string, person: TreeNode, needs: Need[]): number` — the count in the dish's own unit (a row in another unit converted with `convert`; a row that won't convert is skipped); most specific first, `extra` rows never count here: count in the dish name ("Four boiled eggs", "2 phulka": number word or digit at the start) → `portions` row for this dish (dishKey match) at this meal → this dish any meal → a plate need with `shape.include` naming this dish and a `count` → row for this kind at this meal → this kind any meal → 1. At the same level a `by: "family"` row beats `by: "model"`.
  - `type PlateNumbers = { who: string; date: string; meal: string; numbers: Numbers; unknown: string[] }`
  - `plateNumbers(plan: PlannedMeal[], h: Household, numbersOf: (dish: string) => DishNumbers | null): PlateNumbers[]` — adds each `extra` row whose dish is on the plate (and meal matches or is null): the extra item's numbers × count converted to the item's unit; an extra with no numbers is `unknown`; only tracked person nodes, only `status: "cook"`, plates from `presentAt` + `platesFor` (as `decide.ts mealItems` does).
  - `type DayNumbers = { who: string; date: string; numbers: Numbers; meals: Record<string, Numbers>; partial: boolean }`
  - `dayNumbers(plates: PlateNumbers[]): DayNumbers[]`
  - `tracked(h: Household): TreeNode[]` (person nodes with `nutrition?.on`)
- Produces (in `types.ts`): `TreeNode` gains `nutrition?: PersonNutrition`, `portions?: Portion[]` and `targets?: NutritionTarget[]` (import types from `nutrition.ts` with `import type`).

- [ ] **Step 1: Write failing tests** in `nutrition.test.ts`, on a hand-built household (Dad tracked with model portions kind bread 3, dal_curry 1, rice 1 and a family row Roti · Dinner · 3; Appa untracked with family row Paratha · 2; Mom untracked, a group node "Parents" with no children) and a `numbersOf` map (Phulka `bread` 70/2.5/15/0.4/2; Toor dal `dal_curry` 150/9/22/3/4; Poha `one_dish` 250/5/45/6/3):
  - `plateNumbers counts only tracked people`: Lunch plate [Phulka, Toor dal] → one row, who "dad", kcal 360, protein_g 16.5.
  - `servings: dish name count wins`: "Four boiled eggs" with a pieces row 2 → 4 servings.
  - `servings: dish+meal beats dish beats kind`: Dad Roti at Dinner → 3; Dad Phulka at Lunch → 3 (kind bread); add family row Roti · any · 2 → Roti at Lunch 2, Roti at Dinner 3.
  - `servings: family beats model at the same level`: kind bread model 3 + family 4 → 4.
  - `servings: volume converts`: Toor dal (per bowl 150 ml) with family row "1 cup" (200 ml) → 1.333 servings; Phulka (per piece) with a row in cups → skipped, falls to the next level.
  - `extras add to the plate`: Dad row extra Sugar on Tea, 2 tsp; Sugar numbers per tsp 20 kcal/5 g carbs → Dad's breakfast with Tea gains 40 kcal, 10 g carbs; Mom's tea unchanged.
  - `untracked person with counts gets no numbers`: Appa's paratha plate → no PlateNumbers row.
  - `servings: portion need beats default`: need include Idli count 3 → 3.
  - `unknown dish is listed, not zero`: plate with "Mystery curry" → `unknown: ["Mystery curry"]`, and its day `partial: true`.
  - `away meals are not counted and not partial`: Dad with `where` lunch out on Tue → Tue day has breakfast+dinner only, `partial: false`.
  - `group plate never tracked`: a meal whose only plate is "parents" → no rows, no throw.
  - `absent all day`: Dad away all of Wed → no DayNumbers for Wed.
- [ ] **Step 2: Run** `bun test server/core/nutrition.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement** the interfaces above in `nutrition.ts` and the `types.ts` fields.
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `feat(planner): nutrition math per person, meal and day`.

### Task 2: Dish numbers on the dish book

**Files:**
- Modify: `server/db/schema.ts` (library: `nutrition: text("nutrition")` — JSON `DishNumbers`, null = none)
- Modify: `server/dishBook.ts`
- Modify: `server/core/app.ts:54` (wire the book)
- Test: `server/dishBook.test.ts`

**Interfaces:**
- Consumes: `DishNumbers`, `PortionKind` (Task 1).
- Produces (`dishBook.ts`):
  - `dishNumbers(db: Db, dish: string): DishNumbers | null` — family row first, then model row.
  - `keepReadNumbers(db: Db, read: readonly NumbersRead[], by: string, emit?: Emit): void` — same row rules as `keepReadContents` (create a row at the planned meal when none); never overwrites `from: "family"`.
  - `setFamilyNumbers(db: Db, x: { dish: string; meal?: string | null; numbers: DishNumbers["per"]; kind?: PortionKind }, by: string, emit?: Emit): void`
  - `type NumbersRead = { dish: string; meal: string; kind: PortionKind; unit: Measure; per: Numbers }`
  - `type NumbersBook = { of: (dish: string) => DishNumbers | null; keep: (read: NumbersRead[]) => void }` (export from `core/numbers.ts` in Task 3; define here if Task 3 is not yet done and move it there).
  - `numbersBook(db: Db, emit: Emit): NumbersBook`, passed in `app.ts` as `numbers:` beside `contents:`.

- [ ] **Step 1: Write failing tests** in `dishBook.test.ts`: `keepReadNumbers stores and dishNumbers reads back` (Toor dal → kind `dal_curry`, protein_g 9); `family numbers survive a later model read` (setFamilyNumbers protein_g 14, then keepReadNumbers protein_g 9 → still 14, from "family"); `catalog dishes get numbers too` (Phulka, a catalog dish, keepReadNumbers then dishNumbers non-null).
- [ ] **Step 2: Run** `bun test server/dishBook.test.ts` → FAIL.
- [ ] **Step 3: Implement** the column and functions; the kit syncs the schema on boot (no migration file).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(planner): dish numbers kept on the dish book`.

### Task 3: The numbers read (model call)

**Files:**
- Create: `server/core/numbers.ts`
- Modify: `server/core/tiers.ts` (Purpose `"numbers"`, tier `"fast"`; Purpose `"portions"`, tier `"fast"`)
- Test: `server/core/numbers.test.ts`

**Interfaces:**
- Produces:
  - `NUMBERS_SYSTEM` prompt: Indian home cooking, per ONE unit of the household measure that fits the dish, from the fixed list with its sizes (piece: only countable items, a phulka, an idli, an egg; bowl 150 ml: dal, sabzi, curd; cup 200 ml: cooked rice, poha, biryani, tea, milk; tbsp/tsp: sugar, ghee, honey, oil added at the table; never a plate), returns the unit with the numbers (a phulka; of cooked rice; one plate of a one-dish meal; one idli/dosa), the 5 numbers as plain estimates; returns `{ dishes: [{ dish, kind, kcal, protein_g, carbs_g, fat_g, fibre_g }] }`.
  - `readNumbers(ask: Ask, dishes: readonly string[]): Promise<Asked<{ dish: string; kind: PortionKind; unit: Measure; per: Numbers }[]>>` (extras' items are read the same way) — one call for all dishes; drops an answer with an unknown kind or a negative/NaN number; at most 40 dishes a call, more split into calls asked at once.
  - `PORTIONS_SYSTEM` + `defaultPortions(ask: Ask, people: PortionPerson[]): Promise<Asked<Record<string, Portion[]>>>` (kind rows only, `by: "model"`, no meal) — usual home portions per person, given the person's family-said rows so it doesn't contradict them from what is known (adult/child/elder, needs); never asks the family.
  - `type PortionPerson = { id: string; name: string; relation: string /* the node id: "father-in-law", "daughter" */; stage: "toddler" | "child" | "teen" | "adult" | "elder" | null; age: number | null; about: string[]; needs: string[]; said: Portion[] }`.
  - `portionPeople(h: Household, facts: HouseholdFacts | null): PortionPerson[]` — `age`/`stage` from Flock's `household.people` (`age`, `group: "child"`, via `setup.ts` household facts) first, else an age in `about` (`setup.ts CHILD_AGE`), else an elder relation id (father, mother, father-in-law, mother-in-law, grandfather, grandmother, appa, amma, dad, mom of the owner's parents' generation per the node id list in `setup.ts`), else `null`. The prompt sizes by stage: toddler (≤3) ≈ a quarter to a third of an adult, child (4–12) about half, teen and adult full, elder a little less than adult; a `null` stage is sized as an adult. Never asks for weight or height (spec non-goal).
- [ ] **Step 1: Write failing tests** with a fake `Ask` (pattern: `loop.test.ts`): `portionPeople reads stage from Flock age, then about, then relation` (age 2 → toddler; about "4 years old" → child; id "father-in-law" → elder; nothing → null); `readNumbers keeps valid rows` (2 dishes back, 1 with kind "bucket" → 1 kept); `readNumbers splits past 40` (45 dishes → 2 calls); `defaultPortions returns per person` (fake answer for "dad" → `{ bread: 3 }`).
- [ ] **Step 2: Run** `bun test server/core/numbers.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(planner): numbers read and default portions calls`.

### Task 4: Findings and the loop

**Files:**
- Modify: `server/core/nutrition.ts` (findings)
- Modify: `server/core/loop.ts` (LoopInput, learnNumbers, findings, revisable, hardFailed)
- Modify: `server/core/cycle.ts:484` (pass `numbers` from deps like `contents`)
- Test: `server/core/nutrition.test.ts`, `server/core/loop.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces (`nutrition.ts`):
  - `type Gap = { who: string; date: string; target: NutritionTarget; have: number; meals: string[] /* mealKeys of that day's home meals */ }`
  - `targetGaps(days: DayNumbers[], h: Household, plan: PlannedMeal[]): Gap[]` — full days only; `min` gap when have < min, `max` gap when have > max.
  - `gapText(g: Gap, h: Household): string` → e.g. `Dad, Tue 16 Dec: 39 g protein of his 60 g a day (Breakfast 7, Lunch 19, Dinner 13)` (code's observation, may be wrong).
  - `nutritionFindings(plan, h, numbersOf): { guidance: string[]; firm: { key: string; text: string }[] }` — firm: one entry per meal of the gap's day, `key` = mealKey, `text` = `${key}: ${gapText}`.
- Loop changes:
  - `LoopInput.numbers?: NumbersBook`.
  - `learnNumbers(current)`: when `tracked(h).length`, one `readNumbers` for dishes on tracked people's plates in `current` with no numbers; run after the first plan (beside `learnContents`, `loop.ts:300`) **and after each revise round's plan, before its score**.
  - Guidance texts join `findings(current)` (plan + score see them); they never enter `revisable`.
  - Firm entries join `revisable` exactly as `hardBroken` entries do (only for meals that `mayChange`), and count in `hardFailed` as one per `who|date|nutrient`.
- [ ] **Step 1: Write failing tests:**
  - `nutrition.test.ts`: `targetGaps min` (protein min 60, day 39 → one gap, have 39); `targetGaps skips partial days`; `targetGaps max` (carbs max 150, have 185 → gap); `firm findings name each meal of the day`.
  - `loop.test.ts`: `untracked household: no numbers call, same calls as before` (count fake Ask purposes: no "numbers"); `guidance gap never starts a revise round` (scorer all-pass + guidance gap → trace has no "revise"); `firm gap sends its day's meals to revise` (trace has "revise", revise targets are that day's meals); `revise-round dishes get numbers before scoring` (new dish in revise output → numbers call happens before the round's score, gap computed from it); `code never edits the plan` (the loop's returned plan's dishes ⊆ dishes the fake model returned).
- [ ] **Step 2: Run** `bun test server/core/nutrition.test.ts server/core/loop.test.ts` → new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS (existing loop tests still pass).
- [ ] **Step 5: Commit** `feat(planner): target gaps as findings in the plan loop`.

### Task 5: Scorers see the numbers

**Files:**
- Modify: `server/core/decide.ts` (`mealItems` plate text), `server/core/score.ts` (plate lines), both via a shared `plateNumbersText` in `nutrition.ts`
- Test: `server/core/decide.test.ts` (create if absent) or extend an existing decide test

**Interfaces:**
- Produces: `plateNumbersText(n: Numbers): string` → `≈ 360 kcal · 16.5 g protein · 59 g carbs · 3.4 g fat · 8 g fibre`.
- `ScoreInput` gains `numbersOf?: (dish: string) => DishNumbers | null`; the loop passes it. Only tracked people's plate texts get ` (${plateNumbersText})`; their targets are listed in the plate question as `Their nutrition targets (code checks the day): ...`.
- [ ] **Step 1: Failing tests:** `tracked plate question carries numbers`; `untracked plate question unchanged` (string equal to today's).
- [ ] **Step 2: Run** `bun test server/core/decide.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(planner): scorers see tracked plates' numbers`.

### Task 6: The read: tracking, targets, portions, corrections

**Files:**
- Modify: `server/core/read.ts` (prompt section + JSON schema), `server/core/edits.ts` (apply), `server/core/loop.ts` `changeScope`, `server/core/plan.ts` (household section: family-said counts)
- Test: `server/core/read.test.ts`, `server/core/edits.test.ts`, `server/core/loop.test.ts`

**Interfaces:**
- `Changes` gains `nutrition?: { track?: { node: string; on: boolean }[]; portions?: { upsert?: (Omit<Portion, "by"> & { node: string })[]; remove?: { node: string; dish?: string; kind?: PortionKind; meal?: string | null }[] }; targets?: { upsert?: (Partial<NutritionTarget> & { node: string })[]; remove?: string[] }; dishes?: { dish: string; kind?: PortionKind; per: Partial<Numbers>; quote: string }[] }`.
- Read prompt (new section, generic, no family-echo examples per the planner prompt rule): "track X / for everyone" → track; a stated number → a target, `level` firm only when the words are firm (a doctor, "must", "strictly"), else guidance; any count anyone says, tracked or not, in pieces or a household measure ("I eat 3 rotis for dinner", "Appa has 2 parathas", "half a cup of rice", "2 tsp sugar in his tea" as an `extra`) → a portions upsert (`by: "family"`, with `said`), replacing the same person+dish/kind+meal row; a dish's numbers or what changes them ("our dal has paneer") → `dishes` with the read's own estimate of the new numbers (no extra call). Words without a number ("high protein") stay a need as today.
- `applyChanges` writes `nutrition`/`targets` on the node; `dishes` go to `setFamilyNumbers` (cycle, after apply).
- `changeScope`: a tracked node whose `portions` or `targets` changed adds that person's upcoming meals and `who`; an untracked node's portions re-check nothing.
- Plan input (`plan.ts`, the household section): a line per person with family-said counts (`Appa: 2 parathas; Shiva: 3 rotis at dinner`), for everyone, only when any exist; model rows are not shown.
- [ ] **Step 1: Failing tests:** `edits: track on sets nutrition.on`; `edits: target upsert keeps level`; `edits: a said count is saved for an untracked person`; `edits: a family count replaces the same row`; `plan input lists family counts, not model rows` (in `plates.test.ts`); `changeScope: a new target re-checks that person's meals only`; `read: parses a firm and a guidance target` (fake Ask returning the JSON; asserts shape validation keeps both and drops a target with an unknown nutrient).
- [ ] **Step 2: Run** `bun test server/core/edits.test.ts server/core/loop.test.ts server/core/read.test.ts server/core/plates.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(planner): read tracking, targets, portions and dish corrections`.

### Task 7: The offer and the read-back

**Files:**
- Modify: `server/messages.ts` (two fixed texts from Global Constraints), `server/core/cycle.ts` (around `:825` and the rest-of-week step `:1078`), `server/core/householdStore.ts` (`setup.nutritionOffered?: string | null`)
- Test: `server/core/firstPlan.test.ts`

**Interfaces:**
- Offer: on the turn where `settledAt` is newly set (it was null, `r.planOk` true), append `NUTRITION_OFFER` as the message's last line before the link, once ever (`setup.nutritionOffered` = now); recorded in `setup.questions` so the next read sees it as asked.
- Turning tracking on for people without portions: one `defaultPortions` call (Task 3), stored as `by: "model"` rows (family rows kept), then one `readBack(name, portions)` line per person appended to the reply (`I've assumed Dad has 3 rotis, 1 cup rice, 1 bowl dal and 1 bowl sabzi. Tell me if that's off.`); a numbers read over every dish in the shown plan (`learnNumbers` on the plan from today) in the same turn.
- [ ] **Step 1: Failing tests:** `offer comes once, after the first-plan OK` (OK turn message ends with the offer; a second OK turn has none); `first plan message unchanged` (no offer before OK); `yes turns tracking on and reads portions back` (fake read returns track dad; reply has the read-back line; one "portions" call, one "numbers" call).
- [ ] **Step 2: Run** `bun test server/core/firstPlan.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(planner): offer tracking after the first plan, read portions back`.

### Task 8: Showing the numbers

**Files:**
- Modify: `server/core/render.ts` (`daysText`: after a day's meals, one line per tracked person), `server/meals.ts` (`WeekView` days get `nutrition`), `server/core/routes.ts` (`GET /api/plan/nutrition?from&to`), `src/pages/WeekPage.tsx` (+ a small `NutritionRow` in the same file, shared UI components only)
- Test: `server/core/render.test.ts`, `server/core/nutritionRoute.test.ts` (create; boots with `testkit.boot`)

**Interfaces:**
- Message line, exact: `{name}: {kcal} kcal · {protein} g protein · {carbs} g carbs · {fibre} g fibre` (rounded integers; fat on the page only); `{name} (partial)` suffix when partial; target shown as ` (aim ≥60 g protein)` / ` (aim ≤150 g carbs)` after the nutrient it is about. No pass/fail words or marks.
- `WeekView.days[i].nutrition?: { who: string; name: string; numbers: Numbers; meals: Record<string, Numbers>; partial: boolean; targets: NutritionTarget[] }[]` — absent when nobody is tracked.
- API returns `{ days: DayNumbers[], plates: PlateNumbers[] }` for the range.
- [ ] **Step 1: Failing tests:** `daysText adds a line per tracked person`; `daysText unchanged when nobody tracked` (string equal to today's output on the same plan); `nutrition route returns per person per day`.
- [ ] **Step 2: Run** `bun test server/core/render.test.ts server/core/nutritionRoute.test.ts` → FAIL.
- [ ] **Step 3: Implement** server parts, then the Week page rows (per tracked person under each day: each meal's numbers, the day line, target beside it).
- [ ] **Step 4: Run** → PASS; `bun run app:build` builds the page (vite + bundle; this runs app-local `tsc`, allowed).
- [ ] **Step 5: Commit** `feat(planner): nutrition in the plan message and on the Week page`.

### Task 9: Evals: how it runs for each family

**Files:**
- Create: `evals/eval-nutrition.ts`, `evals/lib/nutrition-labels.ts`
- Modify: `evals/README.md` (a section "Eval 3: nutrition")

**What it does (from the spec's family words, written before reading any prompt):**
- Families: every fixture in `evals/families/*.json` plus `server/core/fixtures/{owner-v5-11-home,museglow-2dec,shiva-v5-5}.json`, seeded with `seedFamily` (`live-families.ts`), prod tier models (`appModel({ prodTiers: true })`).
- For each family, three scenarios on the same seeded home, planning the next 7 days with `make_plan`:
  1. **inform**: every adult tracked, no targets.
  2. **guidance**: one adult `protein_g min 60, guidance`.
  3. **firm**: one elder (else an adult) `carbs_g max 150, firm`.
- Report per family: each person's stage and default portions (so the owner can eyeball them); bar: every child's and toddler's bread and rice counts are below every adult's in the same family.
- Report per family × scenario: per-person day totals; revise rounds and model calls by purpose vs a no-tracking baseline run; for guidance and firm, gap per day before the loop (first plan) and after; usual-dish share (share of planned dishes already in the family's history/library).
- Pass bars (exit non-zero if broken): inform and guidance use the same revise rounds as baseline ±0 on ≥ 2 of 3 runs; no run has a plan dish the model didn't return; firm closes or shrinks ≥ 50% of its day gaps across families. Everything else is reported for the owner.
- `nutrition-labels.ts`: 15 common dishes (phulka, plain rice cup, toor dal bowl, moong dal, rajma, chole, paneer bhurji, aloo gobi, bhindi sabzi, poha, upma, idli, plain dosa, curd bowl, boiled egg) with reference per-serving numbers taken from IFCT 2017 / NIN (cite the table per row); `--labels` mode runs `readNumbers` on them and reports % error per nutrient; bar: median error ≤ 20% for kcal and protein.
- Flags: `--only <family>`, `--runs 3`, `--labels`. Costs money: README says so; the plan's executor runs `--labels` and ONE family `--runs 1` to prove it works, and leaves the full run to the owner.

- [ ] **Step 1:** Write `nutrition-labels.ts` (values from IFCT 2017, cited) and a unit test `evals/lib/nutrition-labels.test.ts` that every row has the 5 numbers and a known kind.
- [ ] **Step 2:** `bun test evals/lib/nutrition-labels.test.ts` → PASS.
- [ ] **Step 3:** Write `eval-nutrition.ts` (report written to `evals/results/nutrition-<timestamp>/report.md` + `results.json`).
- [ ] **Step 4:** Run `bun evals/eval-nutrition.ts --labels` and `bun evals/eval-nutrition.ts --only family-a --runs 1`; expected: a report file, exit code reflects the bars.
- [ ] **Step 5: Commit** `test(planner): nutrition eval across families`.

### Task 10: Docs, guide and version

**Files:**
- Modify: `ARCHITECTURE.md` ("This app" section: nutrition files and the `library.nutrition` column), `skills/planner/instructions.md` (what the Meal Planner can do: track macros per person, targets; the Butler answers from this), `CHANGELOG.md`, `flock.app.json` (`5.7.0-beta.1`), catalog version line if the repo's catalog lists the planner version
- [ ] **Step 1:** Edit the docs.
- [ ] **Step 2:** `bun test server/manifest.test.ts` → PASS.
- [ ] **Step 3: Commit** `docs(planner): nutrition per person, 5.7.0-beta.1`.
