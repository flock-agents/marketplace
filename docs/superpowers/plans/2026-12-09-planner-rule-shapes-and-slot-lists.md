# Planner rule shapes and slot lists Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A family's firm rules and box/slot layouts are stored as a few structured shapes, checked in code on every plate
of the plan that creates a meal, fixed by the model, and said back from what was stored.

**Architecture:** The read (one model call) and its second pass write an optional `shape` on a hard need and an optional
`fill` / `planned` on a slot; `edits.ts` validates them. A new pure module, `core/check.ts`, runs after each plan and revise
call in `loop.ts`: it never changes a plate; it returns exact problems that join the revise round's `why` lines. Which meals
may be revised is unchanged. After the last round an `exclude` break is taken off the plate (today's `stripHardBreaks`) and any
other problem is said in one line. Needs without a shape behave exactly as today.

**Tech Stack:** Bun, TypeScript, bun:test, drizzle/SQLite; models over Flock's app-model contract.

**Spec:** `docs/superpowers/specs/2026-12-09-planner-rule-shapes-and-slot-lists-design.md`

**Branch:** `fix/planner-restart-and-box` itself (owner, 9 Dec: these issues came from testing this branch; one branch,
one PR). Worktree: `~/Developer/mp-planner-restart`. All paths below are relative to `apps/planner/`. Anonymisation and squash
happen once, before the first push, over the whole branch.

## Global Constraints

- NEVER run the full test suite or a whole-project `tsc --noEmit` (it crashed the laptop). Run one test file at a time:
  `bun test server/core/<file>.test.ts`. Type-check only the files you touched if needed.
- The repo is PUBLIC. No real family names, health or travel quotes in any committed file; prod-chat lines stay in the
  local, untracked replay folder. Fixtures use anonymised names (Grandpa, the child, Parent A).
- Shapes are written only on needs with `hard: true`. "Mostly", "sometimes", "can suggest", "try to", "once a week" never
  get a shape.
- A `kind` target must be a `kinds.json` kind name or aka; a `group` target must be a `FOOD_GROUPS` key; any other word is a
  `dish` target, matched by dish name words (`loop.ts dishKey`), never turned into an ingredient tag.
- Code never changes a plate except the existing last-step removal of an `exclude` break. The model fixes; code checks.
- Which meals may be revised (`loop.ts revisable`) is unchanged: a change to one meal never re-plans other meals.
- Locked meals (the family's own Week-page edits) are never flagged or changed.
- Said-back lines are worded in code from the stored shape or fill, never from the model's text.
- No PR until the owner has tested locally (dev port ≠ 35625). PRs go to marketplace `stage`.
- Prod reads are read-only. Fake numbers get real OTPs: never confirm a real sign-in.

## Review Focus

1. A need the read marks hard with a shape built from soft words ("you can suggest dal once a week") → no shape is kept;
   the validator in Task 2 cannot see words, so Task 3's read rule and the build-set eval in Task 9 must catch it.
2. A plate the family asked for this time in this message that conflicts with a standing shape ("this Tuesday give him
   rice") → not flagged; the one-off ask wins for that plate.
3. A slot `fill` whose `from` meal is skipped or eaten out that day → the check expects an `own` dish, never the skipped
   meal's dish.
4. A count already in the dish name in words or digits ("Two plain parathas", "2 plain parathas", "Plain paratha") → read
   as 2, 2 and 1; never a false problem on a correct plate.
5. An old need saved before shapes (no `shape`, with `when`) → checked exactly as today through `forbiddenBy` /
   `pairingParts`; no behaviour change for existing households.

---

### Task 1: Shape and fill types, catalog lookups, shape helpers

**Files:**
- Modify: `server/core/types.ts` (Need, RoutineMeal)
- Modify: `server/core/catalog.ts`
- Create: `server/core/shapes.ts`
- Test: `server/core/shapes.test.ts`

**Interfaces:**
- Produces (types.ts):
  - `export type Target = { dish: string; count?: number } | { kind: string } | { group: string };`
  - `export type Shape = { exclude: Target[] } | { include: Target[]; count?: number } | { max_dishes: number } | { when: { has: Target[]; then?: Target[]; not?: Target[] } };`
  - `Need` gains `shape?: Shape`.
  - `export type SlotFill = { from?: { meal: string; when?: Target[] }; own?: Target[]; always?: Target[] };`
  - `RoutineMeal` gains `fill?: SlotFill; planned?: false`.
- Produces (catalog.ts):
  - `kindNamed(word: string): string | null` — the kind whose name or aka matches (`norm`), else null.
  - `kindOf(dish: string): string | null` — the kind holding the catalog item named `dish` (name or aka), else null.
- Produces (shapes.ts):
  - `targetOf(word: string): Target` — group if `FOOD_GROUPS` has it, else kind if `kindNamed`, else `{ dish: word }`.
  - `validTarget(t: unknown): Target | null` — shape-checks raw model output; a `kind` not known by `kindNamed` or a
    `group` not in `FOOD_GROUPS` → null; `count` must be an integer ≥ 1 or absent.
  - `validShape(s: unknown): Shape | null` and `validFill(f: unknown): SlotFill | null` — null when any target is invalid,
    a count < 1, `include`/`exclude`/`has` empty, or `when` has neither `then` nor `not`.
  - `matches(dish: string, t: Target, has?: (dish: string) => string[] | null): boolean` — dish: `dishKey(dish)` equals or
    contains `dishKey(t.dish)` as whole words; kind: `kindOf(dish) === t.kind` or the dish's words contain the kind name;
    group: `containsFood(has?.(dish) ?? [], FOOD_GROUPS[t.group])` or `dishHas(dish, FOOD_GROUPS[t.group])`.
  - `targetWords(t: Target): string` — "egg" / "Dosa" / "2 plain parathas" for said-back lines.
  - `sayShape(n: Need & { node: string }, tree: readonly TreeNode[]): string` and
    `sayFill(slot: RoutineMeal, tree: readonly TreeNode[]): string` — the "Saved: …" lines (Task 4 wires them in).

- [ ] **Step 1: Write the failing tests** in `server/core/shapes.test.ts`:

```ts
test("targetOf resolves group, kind, else dish", () => {
  expect(targetOf("egg")).toEqual({ group: "egg" });
  expect(targetOf("dosa")).toEqual({ kind: "Dosa" });
  expect(targetOf("mixture")).toEqual({ kind: "Namkeen" });
  expect(targetOf("pancake")).toEqual({ dish: "pancake" });
});
test("validShape drops bad shapes", () => {
  expect(validShape({ include: [{ dish: "plain paratha" }], count: 2 })).toEqual({ include: [{ dish: "plain paratha" }], count: 2 });
  expect(validShape({ include: [{ dish: "x" }], count: 0 })).toBeNull();
  expect(validShape({ exclude: [{ kind: "Salad bowl" }] })).toBeNull();
  expect(validShape({ exclude: [{ group: "tags" }] })).toBeNull();
  expect(validShape({ when: { has: [{ kind: "Upma" }] } })).toBeNull();
  expect(validShape({ max_dishes: 1 })).toEqual({ max_dishes: 1 });
});
test("matches by name words, kind, group", () => {
  expect(matches("Masala dosa", { kind: "Dosa" })).toBe(true);
  expect(matches("Two plain parathas", { dish: "plain paratha" })).toBe(true);
  expect(matches("Aloo paratha", { dish: "plain paratha" })).toBe(false);
  expect(matches("Egg curry", { group: "egg" })).toBe(true);
  expect(matches("Green salad", { dish: "salad" })).toBe(true);
  expect(matches("Cucumber raita", { dish: "salad" })).toBe(false);
});
test("said-back lines from the stored shape", () => {
  const tree = [{ id: "grandpa", kind: "person", name: "Grandpa", parent: "household", about: [], needs: [] }] as never;
  expect(sayShape({ id: "n1", node: "grandpa", text: "x", meals: [], hard: true, said: { quote: "", by: null, on: "" },
    shape: { exclude: [{ group: "egg" }, { dish: "mushroom" }] } } as never, tree)).toBe("Saved: Grandpa, never egg or mushroom.");
  expect(sayFill({ name: "Tiffin", for: ["child"], fill: { from: { meal: "Breakfast", when: [{ kind: "Idli" }, { kind: "Dosa" }] },
    own: [{ dish: "pancake" }], always: [{ kind: "Fruit" }] } } as never, tree))
    .toBe("Saved: Tiffin, the breakfast when it's idli or dosa, otherwise pancake, always fruit.");
});
```

- [ ] **Step 2: Run** `bun test server/core/shapes.test.ts` — expect FAIL (module not found).
- [ ] **Step 3: Implement** the types, the two catalog lookups (build a `norm`-keyed map once, like `ITEMS`), and
  `shapes.ts`. Said-back wording follows the spec's examples: exclude "never A or B"; include "<meal>, <count> <dish>";
  max_dishes "<meal>, one item" / "<n> items"; when "when <meal> is <has>, <then> [and no <not>] for <Name>".
- [ ] **Step 4: Run** `bun test server/core/shapes.test.ts` — expect PASS.
- [ ] **Step 5: Commit** `feat(planner): rule shapes and slot fill types, catalog kind lookups`.

### Task 2: Save shapes and fills through edits, validated

**Files:**
- Modify: `server/core/edits.ts` (`need()` at ~147, slot upsert in the routine apply)
- Test: `server/core/edits.test.ts`

**Interfaces:**
- Consumes: `validShape`, `validFill` (Task 1).
- Produces: `need()` keeps `shape` only when `hard` is true and `validShape` passes; an update without `shape` keeps the
  stored one; `shape: null` clears it. Slot upsert keeps `fill` (via `validFill`) and `planned: false` the same way.
  `applyChanges` returns the household unchanged otherwise. A dropped shape or fill is logged through the existing
  edits log line pattern ("edits: shape dropped on <need id>: <reason>").

- [ ] **Step 1: Write failing tests** in `server/core/edits.test.ts`:
  - `"a hard need keeps a valid shape"`: upsert `{ id:"n1", node:"grandpa", hard:true, shape:{ exclude:[{group:"egg"}] } }` → stored need has that shape.
  - `"a soft need never keeps a shape"`: same with `hard:false` → `shape` undefined.
  - `"an invalid shape is dropped, the need kept as text"`: `shape:{ include:[{dish:"x"}], count:0 }` → need saved, `shape` undefined.
  - `"an update without shape keeps it; null clears it"`.
  - `"a slot keeps a valid fill and planned false"`: upsert slot `{ name:"Tiffin", for:["child"], fill:{ own:[{dish:"pancake"}] } }` → stored; `{ name:"School lunch", planned:false }` → stored `planned: false`.
- [ ] **Step 2: Run** `bun test server/core/edits.test.ts` — expect the new tests FAIL.
- [ ] **Step 3: Implement** in `need()` and the slot upsert.
- [ ] **Step 4: Run** `bun test server/core/edits.test.ts` — PASS (old tests too).
- [ ] **Step 5: Commit** `feat(planner): shapes and slot fills saved, validated on save`.

### Task 3: The read writes shapes, fills and `planned: false`

**Files:**
- Modify: `server/core/read.ts` (NEED schema ~319, slot schema ~327, rules near `NEED_RULES` ~45 and slot rules ~135-160,
  `VERIFY_SYSTEM` ~437 and its schema: the same shape/fill rules, and the box rule of spec 5.1 "The read's second pass")
- Test: `server/core/read.test.ts`

**Interfaces:**
- Consumes: the schema fields from Task 1 (`shape` on a need; `fill`, `planned` on a slot), raw as JSON.
- Produces: NEED schema gains `shape` (object, the four variants as optional properties `exclude`, `include`+`count`,
  `max_dishes`, `when`); slot schema gains `fill` and `planned`.

Prompt rules to add (wording is the implementer's, content is fixed):
- A shape only on a hard need, only from firm words ("doesn't eat", "no", "only", "just", "is the rule", a number). Never
  for "mostly", "sometimes", "can suggest", "try to", "once a week", taste or health words. When unsure, no shape.
- Targets: write the family's word for the dish or food; code resolves it. Counts go on the target ("4 boiled eggs":
  `include [{dish:"boiled egg"}], count 4`).
- A pairing ("when X is made, no Y for Grandpa") is `when { has:[X], not:[Y] }`; "if upma, pancake for the child" is
  `when { has:[upma], then:[pancake], not:[upma] }`. Keep writing `when` (dish words) on the need as today.
- A box or slot's own foods go in `fill`: `from` when it takes a meal's dish ("one side of the breakfast", "when we make
  idli or dosa we send that"), `own` for its own dishes, `always` for what goes every time (fruit, "5 almonds").
- "Not from what we make" / bought or school-provided food → the slot with `planned: false`, and no need for it.

- [ ] **Step 1: Write failing tests** in `server/core/read.test.ts` (fake model returning the read JSON; assert the
  saved household after `applyChanges`, and that the prompt text contains the new rules):
  - `"prompt states shapes only on hard needs from firm words"`: `READ_SYSTEM` (or the exported prompt) contains "mostly" and "no shape".
  - `"a slot fill and planned false reach the household"`: fake read with a slot `fill` and a slot `planned:false` → stored.
  - `"a pairing read as when/not is saved with its when words"`.
  - `"verify keeps shapes and makes a box with its own items a slot"`: `VERIFY_SYSTEM` contains the shape rules and no longer says a
    "one side of the breakfast" box is never a slot; a fake verify correction carrying a shape is applied with it.
- [ ] **Step 2: Run** `bun test server/core/read.test.ts` — FAIL.
- [ ] **Step 3: Implement** schema + rules.
- [ ] **Step 4: Run** `bun test server/core/read.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(planner): the read writes rule shapes, slot fills and unplanned slots`.

### Task 4: Said back from what was stored

**Files:**
- Modify: `server/core/keep.ts` (`savedLine` ~277, `pairingLine` ~250), `server/core/cycle.ts` (where slot saves are said;
  the first plan's message ~803-830 gets the recap)
- Test: `server/core/keep.test.ts`

**Interfaces:**
- Consumes: `sayShape`, `sayFill` (Task 1).
- Produces: `savedLine(n, tree)` returns `sayShape(n, tree)` when `n.shape` is set, else today's line; `pairingLine` the
  same for a need with a `when` shape. A slot saved or changed with a `fill` or `planned:false` gets one line:
  `sayFill(slot, tree)` or `"Saved: <slot> is not planned, it isn't made at home."`
- Produces: `recapText(h: Household): string` (keep.ts) — spec 5.2b: the slots line(s), then firm rules grouped by person,
  at most 10 lines, ending exactly "Tell me if anything's wrong."; sent before the first plan's message (`setup.firstPlan`
  not yet set). More than 3 saved lines in one later message are grouped by person under one "Saved:".

- [ ] **Step 1: Write failing tests** in `server/core/keep.test.ts`:
  - `"a shaped need is said from its shape"`: include count 2 plain paratha at Lunch for "the child" → `"Saved: the child's Lunch, 2 plain parathas."`
  - `"a when shape is said from its shape"`: `"Saved: when Breakfast is upma, pancake and no upma for the child."`
  - `"a need without a shape is said as today"` (an existing expectation, unchanged).
  - `"recap lists slots and firm rules, no soft ones, ends with the one line"`: a household with Breakfast/Lunch/Dinner, a
    Tiffin for the child Mon-Fri, a `planned:false` school lunch, one exclude, one include, one soft need → the soft need's
    words are absent; last line is `Tell me if anything's wrong.`; no "rules" pointer.
- [ ] **Step 2: Run** `bun test server/core/keep.test.ts` — FAIL.
- [ ] **Step 3: Implement**; wire the slot line in `cycle.ts` where the reply lists saved lines.
- [ ] **Step 4: Run** `bun test server/core/keep.test.ts` then `bun test server/core/tellLines.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(planner): rule shapes and slot fills said back from what was stored`.

### Task 5: Slot days: unplanned slots and custom-slot days

**Files:**
- Modify: `server/core/slots.ts` (`slotDays` ~84)
- Test: `server/core/slots.test.ts`

**Interfaces:**
- Produces: `slotDays` never returns a day for a slot with `planned === false`. A custom slot with `weekdays` (or none)
  appears on every matching day of the range.

The 9 Dec replay planned a custom "Bus snack" slot (school days) only on its first day. Diagnose first (superpowers:
systematic-debugging): is it `slotDays`, the plan call's asked meals, or the model's output being dropped? Fix at the cause.

- [ ] **Step 1: Write failing tests** in `server/core/slots.test.ts`:
  - `"an unplanned slot has no days"`: slots `[Breakfast, {name:"School lunch", planned:false}]`, 7 days → no `School lunch` rows.
  - `"a school-days custom slot is on every school day"`: `{ name:"Bus snack", for:["child"], weekdays:["Mon","Tue","Wed","Thu","Fri"] }` from a Monday, 7 days → 5 rows.
  - If the cause is outside `slotDays`, add the failing test in that module's test file instead and note it in the report.
- [ ] **Step 2: Run** `bun test server/core/slots.test.ts` — FAIL.
- [ ] **Step 3: Implement** the fix at the cause.
- [ ] **Step 4: Run** `bun test server/core/slots.test.ts` — PASS.
- [ ] **Step 5: Commit** `fix(planner): an unplanned slot is never planned; a custom slot on all its days`.

### Task 6: `core/check.ts`, exact problems, no changes to plates

**Files:**
- Create: `server/core/check.ts`
- Test: `server/core/check.test.ts`

**Interfaces:**
- Consumes: `matches`, `targetWords` (Task 1); `isStaple` (catalog.ts); `presentAt` (presence.ts); `COUNT` / `dishKey`
  (loop.ts; export `COUNT` if needed); `forbiddenBy` / `pairingParts` (loop.ts) for needs without a shape.
- Produces:
  - `export type Problem = { key: string; who: string | null; need: string; text: string; exclude: boolean };`
    (`key` = `mealKey`; `text` is the revise line, e.g. `"Tue 15 Dec Lunch, the child: the rule says 2 plain parathas; the plate has 1 plain paratha."`)
  - `export function checkPlan(meals: readonly PlannedMeal[], h: Household, o: { locked: ReadonlySet<string>; asked?: ReadonlyMap<string, string>; has?: (dish: string) => string[] | null }): Problem[]`
    — pure; never returns a problem on a locked meal, nor on a plate the family's ask for that meal this message names
    (`asked`: meal key → the want text; a plate of a person it names is skipped for shapes it contradicts).
  - `export function dishCount(dish: string): number` — leading number in words or digits, 1 when none ("Four boiled eggs" → 4).
  - `export function hardNeedBreakList(...)` moves here from loop.ts with the same signature and result for needs without a
    shape (re-exported from loop.ts so callers do not change).

What it checks (spec 5.3): `exclude`, `include` (+count via `dishCount`), `max_dishes` (non-staples), `when` (`then` missing
or `not` present), slot `fill` (`from` dish matched by `when` or an `own` dish; `always` items present; a `from` meal that is
skipped, out or ordered in expects `own`), and another slot's `own` dish on this meal's shared plates (not on a plate a
person's shape set).

- [ ] **Step 1: Write failing tests** in `server/core/check.test.ts`, one per case:
  - `"one plain paratha against two is a problem, worded exactly"` → text equals the example above.
  - `"Two plain parathas / 2 plain parathas pass"`; `"dishCount reads words and digits"`.
  - `"tiffin with poha when breakfast is upma and own is pancake is a problem"`; `"tiffin with masala dosa when breakfast is masala dosa passes"`; `"tiffin from a skipped breakfast expects own"`; `"missing always fruit is a problem"`.
  - `"when upma: no pancake on the child's plate is a problem; under oneMeal too"`.
  - `"max_dishes counts non-staples only"`.
  - `"mixture on the shared breakfast is a problem; pancake from the child's when shape is not"`.
  - `"exclude by group through contents"` (`exclude: true` on the problem).
  - `"a one-off ask for the plate is not flagged"`; `"locked meals are not flagged"`.
  - `"an unshaped need is checked as today"` (the moved `hardNeedBreakList` tests keep passing).
- [ ] **Step 2: Run** `bun test server/core/check.test.ts` — FAIL.
- [ ] **Step 3: Implement** `check.ts`; move `hardNeedBreakList` and re-export it from loop.ts.
- [ ] **Step 4: Run** `bun test server/core/check.test.ts`, then `bun test server/core/loop.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(planner): code checks rule shapes and slot lists, worded for the revise round`.

### Task 7: The check in the plan loop; the model fixes

**Files:**
- Modify: `server/core/loop.ts` (`planLoop` ~269–480, `stripHardBreaks` ~215, `revisable` — its filter unchanged)
- Modify: `server/core/plan.ts` (plan and revise prompts carry shapes and slot lists in stored words; `MEAL_RULES` gains
  "a dish with a count in a rule is written with that count")
- Modify: `server/core/context.ts` (`needsText`: "(checked by code)" on shaped needs), `server/core/score.ts` /
  `decide.ts` (do not ask about shaped needs)
- Modify: `server/core/cycle.ts` (the message's one line per problem left after the last round)
- Test: `server/core/loop.test.ts`, `server/core/firstPlan.test.ts`

**Interfaces:**
- Consumes: `checkPlan`, `Problem` (Task 6); `sayShape` / `sayFill` wording for the prompts (Task 1).
- Produces:
  - In `planLoop`: `checkPlan` after the plan call and after each revise call; each problem's `text` joins its meal's
    `why` in `revisable`'s output **only for meals `revisable` already allows** (asked, a need changed now, or a code-found
    break: the problem counts as a code-found break, as `hardBroken` does today). No new meals become revisable.
  - A round's ranking counts problems the way it counts hard breaks today.
  - After the last round: `exclude` problems → `stripHardBreaks` (reads the shape); other problems →
    `LoopResult.unfixed: string[]`, worded for the family ("Tuesday lunch has one paratha for the child, not two."), and
    `cycle.ts` adds them to the message once.
  - The scorer sees shaped needs marked "(checked by code)" and the score/decide paths do not judge them.

- [ ] **Step 1: Write failing tests**:
  - `firstPlan.test.ts` `"two parathas: the plan that creates lunch is revised with the exact problem"`: fake planner gives
    "Plain paratha"; the revise call's prompt contains "the rule says 2 plain parathas; the plate has 1 plain paratha";
    the fake revise returns "2 plain parathas" and the kept plan has it.
  - `firstPlan.test.ts` `"a box missing its fruit goes to revise with the problem"`.
  - `firstPlan.test.ts` `"a problem left after the last round is said once"`: the fake revise never fixes it → message
    contains the family-worded line; no dish added by code.
  - `loop.test.ts` `"a change to one lunch never revises other lunches"`: an asked Monday lunch with a problem on Tuesday
    lunch for a need not changed now → only Monday is in the revise targets.
  - `loop.test.ts` `"a new standing shape reaches planned meals that break it"` (a need saved this message).
  - `loop.test.ts` `"an exclude break left at the end is taken off, read from the shape"`.
- [ ] **Step 2: Run** each file — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** one at a time: `bun test server/core/loop.test.ts`, `server/core/firstPlan.test.ts`,
  `server/core/feedback.test.ts`, `server/core/oneMealForAll.test.ts`, `server/core/contents.test.ts`,
  `server/core/boxes.test.ts`, `server/core/liveRun1208.test.ts` — all PASS.
- [ ] **Step 5: Commit** `feat(planner): shapes checked in the plan loop, fixed by the model, the rest said`.

### Task 8: Evals: build set, check set, hard-break report

**Files:**
- Modify: `scripts/replay-read.ts` (add `--lines <local json>` for families whose lines are not in the repo; report each
  saved shape and fill against its line)
- Create: `evals/families/shapes.ts` (anonymised expectations for the build set)
- Modify: `scripts/replay-v5.ts` (report gains "hard shapes broken on plates: N" with each break)
- Modify: `evals/families/cases.ts` (plan cases for the three open replay failures)
- Test: `scripts/replay-v5.test.ts`, `evals/families/shapes.test.ts`

**Interfaces:**
- `shapes.ts` exports `BUILD_SET: { family: "family-b" | "family-a" | "family-c"; node: string; expect: { shape?: Shape; fill?: { slot: string } & SlotFill; planned?: { slot: string }; none?: true }; about: string }[]` — 15 firm rules, 8 layout statements, 10 soft lines (`none: true`), in anonymised words. `about` is a short anonymised description, never the family's quote.
- `scoreShapes(h: Household, set = BUILD_SET): { pass: number; fail: { about: string; got: unknown }[] }` — pure; a
  `shape` expectation passes when a need on `node` has a shape whose targets `matches` the expected targets (order-free);
  `none` passes when no need on `node` carries a shape for it.
- The prod-chat lines stay local: `--lines` reads `<scratch>/replay3/<family>-script.json` (path passed in, never
  committed).

- [ ] **Step 1: Write failing tests**: `shapes.test.ts` — `scoreShapes` on a hand-made household passes/fails as expected;
  `replay-v5.test.ts` — on the fake model the report contains "hard shapes broken on plates: 0".
- [ ] **Step 2: Run** each — FAIL.
- [ ] **Step 3: Implement**; add the three `op: "plan"` cases to `cases.ts` (two parathas, box items, no kept FAIL).
- [ ] **Step 4: Run** `bun test evals/families/shapes.test.ts`, `bun test scripts/replay-v5.test.ts` — PASS.
- [ ] **Step 5: Commit** `test(planner): rule-shape build set, hard-break report, plan cases`.

### Task 9: Run the build set and the check set; release notes

**Files:**
- Modify: `CHANGELOG.md`, `package.json`, `manifest.json` (version 5.4.0-exp.1)
- Create: `.superpowers/sdd/<plan>/eval-report.md` (git-ignored)

- [ ] **Step 1: Build set (real model, flock-balanced):** `bun scripts/replay-read.ts --family family-b,family-a,family-c --lines <replay3 path> --prod-tiers`
  → `scoreShapes` 33/33 (15 shapes, 8 layout, 10 none). Any miss: fix in Task 3's prompt rules and re-run; record each
  run's score in `eval-report.md`.
- [ ] **Step 2: Check set:** `bun scripts/replay-read.ts --family manish,owner,museglow --prod-tiers` (if `replay-read.ts`
  has no `museglow` lines yet, add them from `core/fixtures/museglow-2dec.json` as part of Task 8) → every existing check
  still "yes"; list any shapes saved and judge each against the spec (firm words only). Then
  `bun scripts/replay-v5.ts --prod-tiers` → "hard shapes broken on plates: 0". A build-set pass with a check-set failure
  is reworked, not shipped.
- [ ] **Step 3: Live cases:** `bun evals/live-families.ts --case <id>` for each case added in Task 8 and every existing
  case touching pairings, boxes, oneMeal or contents — PASS.
- [ ] **Step 4: Planner-direct replay** of the three prod chats (`evals/replay3-direct.local.ts`, local): no FAIL kept, the
  two parathas, the box items and the bus snack on every school day; findings appended to `REPLAY-FINDINGS.md` (local).
- [ ] **Step 5: Release notes and version:** CHANGELOG 5.4.0-exp.1 in the family's words (rules you state firmly are
  kept on every plate; boxes have their own dishes and share the meal when you say; what isn't made at home isn't
  planned), no internal names; bump version; commit `Planner 5.4.0-exp.1: rule shapes and slot lists`.
