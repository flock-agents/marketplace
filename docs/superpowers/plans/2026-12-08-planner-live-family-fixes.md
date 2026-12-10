# Planner live family fixes (5.3.2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn family-a's and family-b's real 7–8 Dec messages into tests, and fix the Meal Planner so it restarts setup on request, handles separate boxes, keeps one entry per person, removes what was asked from every plate, and saves each request as this time, from now on or an option.

**Architecture:** Everything stays inside the existing read → plan → check → reply cycle (`server/core/cycle.ts` `message()`), with one read model call per message. The read gains a few fields (`setup_restart`, a touch's `remove` and `keep`, `options`, `rules_asked`); code applies them and holds the guarantees: restart state, person lookup, removal check, reply-claim check, `packed` only from `routine.where`, and the one-line "what was saved" wording.

**Tech Stack:** Bun + TypeScript, bun:test, drizzle/SQLite (`server/db/schema.ts`), real models over OpenRouter for live evals (`evals/lib/model.ts` `appModel`).

**Spec:** `docs/superpowers/specs/2026-12-08-planner-restart-and-separate-box-design.md` (read it fully, especially "Calls made after the builder review").

## Global Constraints

- Work in `<worktree>` (branch `fix/planner-restart-and-box`). Run git only as `git -C <worktree> ...`. Never `commit -a`; add named files only; check the commit landed (`git -C ... log -1 --stat`).
- Planner code in `apps/planner` only. Flock is untouched. Part 5 is out of scope.
- **Tests come from the family's words first.** Each task's first test step quotes the real message and states the saved result expected. Write it before opening the prompt you will change.
- **NEVER run the full test suite or a whole-server `tsc --noEmit`** (it crashed the laptop). Run only named files: `cd apps/planner && bun test server/core/<file>.test.ts`.
- One read model call per message stays. Meaning is read by the model. Guarantees live in code: removals checked, reply claims checked, person lookup, rule-kind wording, `packed` only by `routine.where`.
- Old 5.2.2 / 5.3.1 data must still load, duplicate people included (`father` + `father-in-law`; `self` + `wife` + `naveen`). No code migration merges people (hand cleanup on prod, spec part 3).
- Quotes saved are the family's own words, never the Butler's paraphrase.
- Option default frequency: **at most once every 2–3 weeks** unless they say how often (implement as "not within the last 14 days", `OPTION_GAP_DAYS = 14`).
- Unclear this-time/always → ask one question with two options (e.g. "Just this Saturday, or every Saturday?"); the planned meal changes now; nothing standing is saved until they answer; any reply that is not a choice leaves it as this time.
- Reply lines (code-worded, exact): `"Changed this Saturday only."` / `"Saved: every Saturday from now on."` / `"Added to your Saturday lunch options."` (weekday and meal filled from what was saved).
- Live evals cost money: run only the current task's cases. Each case runs 3 times; all 3 must pass. Prod tiers: flock-fast = `google/gemini-3.1-flash-lite`, flock-balanced = `google/gemini-3.5-flash-lite`.
- Live-eval fixtures hold only the household/plan fields a case needs: no phone numbers, no emails, no prod db committed.
- Any e2e uses fake phone numbers only; never sign in to real sites.
- No PR until the owner has tested on a local stack (port other than 35625). PR targets marketplace `stage`.
- Version 5.3.2 + CHANGELOG entry in `apps/planner` in the final task; catalog and tag only at merge.

## Lanes and shared files

- **Lane 1** = Tasks 2–3 (restart, boxes). **Lane 2** = Tasks 4–5 (one person one entry, changing one meal). **Lane 3** = Tasks 6–8 (this time / from now on / option); starts after Task 5 is merged into the branch. Task 1 (live-eval harness) runs first, before the lanes split. Task 9 is last.
- File ownership: Lane 1 owns `core/setup.ts`, `setupFocus.ts`, `core/householdStore.ts` (`SetupState`), `core/plan.ts`, `core/presence.ts`. Lane 2 owns `core/edits.ts`, `core/loop.ts`, `core/score.ts`, `core/reply.ts`. Lane 3 owns new `core/keep.ts`, `dishBook.ts`, `core/routes.ts`.
- `core/read.ts` is shared, by section of `READ_SYSTEM`: Lane 1 edits the `routine.cooks` box sentence ("Tiffins and boxes are packed plates…"), the `"setup_continue"` paragraph (adds `setup_restart` after it) and `VERIFY_SYSTEM`'s box sentence. Lane 2 edits the `tree` paragraph (person ids, "A person node's id is their relation to whoever is speaking…") and the "Planned meals: … touches" paragraph. Lane 3 edits the "Feedback on the plan" paragraph and adds `options` / `rules_asked`. Each lane adds its own schema properties and `RawRead`/`ReadResult` fields; merge order Lane 1 → Lane 2 → Lane 3 resolves conflicts.
- `core/cycle.ts` `message()` is shared: Lane 1 edits the `next.setup` object; Lane 2 edits "Step 1, a touch change"; Lane 3 adds after Step 1 and before `keepQuestion`.

## Review Focus

1. A restart ask said while a quick plan is still being offered ("lets start the meal planning from start" with `setup.offer` set) → the restart wins; `offer` and `paused` clear. Test in Task 2.
2. A home upgraded from 5.2.2 with duplicate people (`father` and `father-in-law`) gets "my dad" from Manish → the existing `father-in-law` is used, `father` is not touched or recreated, and the file still loads. Test in Task 4.
3. "No need for egg curry" when egg curry is on only some plates of that meal, or on none → no failure loop; a dish not there is not a failure, and the reply does not claim a removal. Test in Task 5.
4. An option that comes due in a plan where that day's meal is eaten out or skipped → it is not forced on another day; it waits. Test in Task 7.
5. The pending "Just this Saturday, or every Saturday?" choice is answered after the Saturday has passed → the standing need is still saved when they say every Saturday; nothing re-plans a past day. Test in Task 6.

---

### Task 1: Live family eval harness (before the lanes)

**Files:**
- Create: `apps/planner/evals/live-families.ts`
- Create: `apps/planner/evals/families/family-b.json`, `apps/planner/evals/families/family-a.json` (household tree with ids/names/relations/needs/routine, the Saturday 2026-12-12 plan rows, setup state; nothing else)
- Create: `apps/planner/evals/families/cases.ts`
- Reference (do not commit): `evals/replay-prod-tell.local.ts`, `evals/replay-prod-plan.local.ts`, snapshot `<scratch>/app.pre1156.db`

**Interfaces:**
- Produces: `type LiveCase = { id: string; family: "family-b" | "family-a"; now: string; line: { who: string; relation?: string; text: string }; op?: "tell" | "plan"; check: (k: Booted, r: unknown) => string[] /* failures, [] = pass */ }`; `export const CASES: LiveCase[]` in `cases.ts`; CLI `bun evals/live-families.ts --case <id>[,<id>] [--runs 3]` exits non-zero unless every run of every case passes. `seedFamily(k: Booted, f: FamilyFixture): void` loads a fixture into a fresh `boot()` home through the stores (not raw prod tables).
- Later tasks add their cases to `CASES` and run only those.

- [ ] **Step 1: Extract fixtures.** Read the snapshot with sqlite3 and copy into the JSON only: household tree (ids, names, `about`, needs with `said`), `routine`, setup state, and Saturday 2026-12-12 plan rows. Strip any phone, email, Flock ids. Grep the fixtures: `grep -nE '[0-9]{10}|@' apps/planner/evals/families/*.json` → no hits.
- [ ] **Step 2: Write the harness** from the local replay script's shape: `appModel({ upstream: { fast: "google/gemini-3.1-flash-lite", balanced: "google/gemini-3.5-flash-lite", "balanced-reasoning": "google/gemini-3.5-flash-lite", best: "google/gemini-3.5-flash-lite" }, prodTiers: true })`, a temp dir per run, `k.op("tell", { lines: [line] })`, then `check`. Print per-case `pass n/3` and the total spend.
- [ ] **Step 3: Baseline case** `cg-steamed-rice-baseline`: Manish (relation `husband`), now `2026-12-08T12:00:00+05:30`, "just make steamed rice for dad on saturday. No need for egg curry and separate egg, since the satti soru already has egg in it." Check: the reply's message is non-empty. Run `cd apps/planner && bun evals/live-families.ts --case cg-steamed-rice-baseline --runs 1`. Expected: runs, 1/1 pass (it only proves the harness).
- [ ] **Step 4: Commit** `git -C … add apps/planner/evals/live-families.ts apps/planner/evals/families/` → `test(planner): live family eval harness`.

---

### Task 2: Start the setup again (Lane 1, part 1)

**Files:**
- Modify: `apps/planner/server/core/read.ts` (`READ_SCHEMA.properties.setup_restart`, `RawRead`, `ReadResult.setupRestart`, prompt paragraph after `"setup_continue"`)
- Modify: `apps/planner/server/core/householdStore.ts` (`SetupState.review?: string | null`)
- Modify: `apps/planner/server/core/setup.ts` (`Step` union, `statusOf`, `knownOf`, new `restartSetup`)
- Modify: `apps/planner/server/core/cycle.ts` (`message()`: the `next.setup` object)
- Modify: `apps/planner/server/setupFocus.ts` (case `"review"`)
- Test: `apps/planner/server/core/restart.test.ts` (new), `apps/planner/server/core/setup.test.ts`

**Interfaces:**
- Produces: `ReadResult.setupRestart: boolean`; `export const REVIEW_ID = "review"`; `export function restartSetup(setup: SetupState, now: string): SetupState` — sets `review = now`; clears `firstPlan`, `feedbackAt`, `settledAt`, `offer`, `paused`, `doneAt`; clears `skipped` except meal skips (ids in `MEAL_QUESTIONS`, spec call 1); keeps `answered`, `questions`, `chat`, `read`. `Step` gains `{ do: "review"; known: string[] }`. `knownOf` adds `"<Meal>: not planned"` for each skipped meal.

- [ ] **Step 1: Write the failing tests (family's words first).**
  - `restart.test.ts` `"lets start the meal planning from start" restarts the setup`: boot a home with `firstPlan`, `feedbackAt`, `settledAt`, `skipped: ["cookTime", "familyBreakfast"]`, needs and a cook. Fake read answer `{ setup_restart: true, touches: [], answered: [], saved: [], plan_ok: false }` for Jaya's line. Expect after `k.op("tell")`: `setup.review` set; `firstPlan`, `feedbackAt`, `settledAt`, `offer` null; `paused` false; `skipped` equals `["familyBreakfast"]`; household needs and cook unchanged; status step `{ do: "review" }` and its `known` contains the cook line and `"Breakfast: not planned"`; focus text never contains "already saved".
  - `"do the meal planning setup again" while the quick-plan offer is open` (Review Focus 1): same, starting with `setup.offer` set → `offer` null, step `review`.
  - `the review reply closes it, then unasked questions, then first_plan`: after review is handed out, a reply "the cook comes at 8 not 7" → `review` null; step is `ask` for a question not in `answered`; once none is open, step is `first_plan` with `from = firstPlanStart(now).day`, `days: 7`.
  - `first_plan after a restart replaces that week's rows`: existing rows for the 7 days are replaced, not duplicated (`k.planner.week.plans.list` count per meal = 1).
  - `read.test.ts`-style prompt test: `READ_SCHEMA.properties.setup_restart` exists and `READ_SYSTEM` says it stays false for "change Saturday's dinner" and "plan tomorrow again".
- [ ] **Step 2: Run** `cd apps/planner && bun test server/core/restart.test.ts` → FAIL (`setup_restart` unknown / step not `review`).
- [ ] **Step 3: Implement.** Read field + prompt sentence (true when they ask to do the setup or meal planning over; false for changing a dish or re-planning a day). In `message()`, after `offerAnswer`, `if (r.setupRestart) next.setup = restartSetup(next.setup, now)`. In `statusOf`, before `if (!firstDay)`: `if (setup.review) return { ...base, stage: "asking", gaps: [], step: { do: "review", known }, handOut: [REVIEW_ID] }`; when `closeHandedOut` closes `REVIEW_ID`, set `review: null` (it must not land in `answered`). `setupFocus.ts` `"review"`: one message with the saved outline (the `known` lines) and the ask "What's wrong or missing?"; never "the setup's already saved".
- [ ] **Step 4: Run** `bun test server/core/restart.test.ts server/core/setup.test.ts server/core/firstPlan.test.ts` → PASS.
- [ ] **Step 5: Live cases.** Add `hb-restart-1` (Jaya, "lets start the meal planning from start") and `hb-restart-2` ("do the meal planning setup again") on the family-a fixture: check `setup.review` set and the focus has no "already saved"; plus `hb-not-restart` ("change saturday dinner to rajma") → `review` not set. `bun evals/live-families.ts --case hb-restart-1,hb-restart-2,hb-not-restart` → 3/3 each.
- [ ] **Step 6: Commit** the named files → `feat(planner): start the setup again on request`.

---

### Task 3: Boxes — separate box vs part of a meal (Lane 1, part 2)

**Files:**
- Modify: `apps/planner/server/core/read.ts` (`routine.cooks` box sentence; `VERIFY_SYSTEM` "A tiffin or lunch box is a packed plate of its meal, never a slot of its own.")
- Modify: `apps/planner/server/core/plan.ts` (`PLAN_SYSTEM` packed bullet, line ~46: a packed plate takes that meal's dish; only named extras; no second main dish unless a saved need asks)
- Modify: `apps/planner/server/core/presence.ts` (new `packedByWhere`), applied in `perPerson` in `plan.ts`
- Test: `apps/planner/server/core/boxes.test.ts` (new)

**Interfaces:**
- Produces: `export function packedByWhere(plates: Plate[], where: Household["routine"]["where"], date: string, meal: string): Plate[]` — sets `packed: true` exactly where a `routine.where` item says `packed` for that person, meal and weekday; removes it everywhere else. Lane 2 (Task 5) relies on it for "two plates marked packed on a Saturday".

- [ ] **Step 1: Write the failing tests.**
  - `Navi's snack box is its own slot`: fake read for Navi's voice note ("Chirag also takes a snack box to his school, which is different from what we eat in breakfast… fresh fruit along with maybe a pancake or a paneer pakora… which he can easily eat with his fingers") returning a slot `Snack box` Mon–Fri with a time and Chirag's need; expect `routine.meals` has it, `presentAt(tree, where, "2026-12-14", "Snack box")` is only Chirag, and `slotDays(...)` from Monday includes it Mon–Fri. (Code-only parts; the read itself is checked live.)
  - `Yash's tiffin is breakfast packed`: `packedByWhere` with where `{ who: "yash", meal: "Breakfast", weekdays: ["Mon".."Fri"], where: "packed" }` → his Monday Breakfast plate packed, Saturday's not; a model plate packed on Saturday Lunch for `husband` is unpacked (Review Focus for Task 5's "two plates marked packed on a Saturday").
  - `a one-person slot added after the plan gets planned` (spec call 6): home with a plan for the week, then the `Snack box` slot added; `rangeRun` / next week's targets include `Snack box` Mon–Fri. If this fails for a reason outside the planner, record it in the task report and skip the fix (spec call 6).
- [ ] **Step 2: Run** `bun test server/core/boxes.test.ts` → FAIL.
- [ ] **Step 3: Implement** `packedByWhere` and call it inside `perPerson`; rewrite the two box sentences: a box that *is* a meal ("his lunch goes in a tiffin", "one side of the breakfast") stays a packed plate of that meal with that meal's dish; a box called separate or different ("different from breakfast", "other than breakfast and lunch", "a bus snack") is its own slot in their words, on the days given (Mon–Fri for school), with a time, eaten only by that child, contents in the slot's `usual` and as a need on the child. Plan prompt: a packed plate takes that meal's dish; only extras they named (fruit, nuts) at the meal they named.
- [ ] **Step 4: Run** `bun test server/core/boxes.test.ts server/core/plates.test.ts server/core/slots.test.ts` → PASS.
- [ ] **Step 5: Live cases** (3/3 each): `hb-snack-box` (Navi's voice note) → a new slot other than Breakfast/Lunch, only Chirag eats it, Mon–Fri; `hb-snack-other` ("a snack… other than breakfast and lunch") → same; `cg-bus-snack` (Lata: "makhana or a peanut butter sandwich or a biscuit or a mixture" for the bus) → a `Bus snack`-like slot; `cg-tiffin-same` (Lata: "one side of the breakfast that is made in the morning, one side of fruit, five almonds and one walnut") → no new slot, a packed Breakfast where-item for Yash; `hb-tiffin-counter` ("Chirag takes his lunch in a tiffin") → no new slot; and a plan case `cg-one-breakfast` (op `plan`, a weekday): Yash's Breakfast plate holds the family's breakfast main and no other main dish ("we only need one breakfast item per day"), fruit not at Lunch.
- [ ] **Step 6: Commit** → `fix(planner): a separate box is its own meal; a tiffin takes its meal's dish`.

---

### Task 4: One person, one entry (Lane 2, part 3)

**Files:**
- Modify: `apps/planner/server/core/read.ts` (`tree` paragraph: ids are relations to whoever set up the planner; the speaker's bracketed relation translates their words; what a speaker says about themselves goes on their own entry)
- Modify: `apps/planner/server/core/edits.ts` (new `ownerRelation`, `findPerson`; `applyChanges` maps a new person upsert onto an existing node)
- Test: `apps/planner/server/core/people.test.ts` (new), `apps/planner/server/core/edits.test.ts`

**Interfaces:**
- Produces: `export function ownerRelation(speaker: string /* relationWord of the speaker */, said: string /* relationWord of who they named */): string` — e.g. (`"husband"`, `"father"`) → `"father-in-law"`; (`"husband"`, `"wife"`) → `"self"`; (`"husband"`, `"self"`) → `"husband"`; `""` when unknown. `export function findPerson(tree: readonly TreeNode[], p: { name: string; relation: string }): TreeNode | null` — by name first (case-insensitive, `relationWord`-aware), then by relation id (spec call 5). In `applyChanges`, a `tree.upsert` of a person whose id is not in the tree resolves through `findPerson`; the matched id replaces the new id in that upsert and in every `needs.upsert[].node` and `routine.where.upsert[].who` of the same `Changes`.

- [ ] **Step 1: Write the failing tests.**
  - `Manish's "my dad" is the saved father-in-law`: tree `self` (Lata), `husband` (Manish), `yash`, `father-in-law` (Appa) with need "No eggs or mushrooms". Fake read for Manish (relation `husband`): "my dad has lunch at home" upserting node `father`. Expect no `father` node; a `where` item on `father-in-law`; the need intact.
  - `"I also take my four eggs" goes on Manish`: fake read puts the need "Four boiled eggs with his packed lunch" on node `self`; with speaker `husband` and quote by Manish, assert the saved need is on `husband`, not `self`. (Code rule: a need whose quote's `by` is a speaker known by relation and whose text is first person goes on that speaker's node.) If this cannot be decided in code without the model, make it a prompt-only change and move the assertion to the live case.
  - `Navi's family of three is three people`: tree `self` (Jaya), `naveen`; Navi (relation `husband`): "We are a family of three, myself, my wife Jaya, and my four-year-old son Chirag" with fake read upserting `wife` (Jaya), `son` (Chirag) → result has `self`, `naveen`, `son`; no `wife`.
  - `old duplicates still load` (Review Focus 2): a 5.2.2 tree with both `father` and `father-in-law` loads through `householdStore.load()`; a later "my dad" from Manish resolves to `father-in-law` by name ("Appa") first if named, else by translated relation; `father` stays as it was.
- [ ] **Step 2: Run** `bun test server/core/people.test.ts` → FAIL.
- [ ] **Step 3: Implement** `ownerRelation` (a small table over the `KIN` words in `edits.ts`), `findPerson`, the remap in `applyChanges`, and the prompt paragraph (replace "A person node's id is their relation to whoever is speaking…" with: relation to whoever set up the planner; a line's bracketed relation translates "my dad", "my wife", "I").
- [ ] **Step 4: Run** `bun test server/core/people.test.ts server/core/edits.test.ts server/core/profile.test.ts` → PASS.
- [ ] **Step 5: Live cases** (3/3): `cg-my-dad` ("my dad has lunch at home", Manish/husband) → no new person, where on `father-in-law`; `cg-four-eggs` ("I also take my four eggs") → need on `husband`; `hb-family-of-three` (Navi/husband) → no new `wife`, son added once.
- [ ] **Step 6: Commit** → `fix(planner): one person, one entry across speakers`.

---

### Task 5: Changing one meal — removals and honest replies (Lane 2, part 4)

**Files:**
- Modify: `apps/planner/server/core/read.ts` (touches paragraph; touch schema gets `remove`)
- Modify: `apps/planner/server/core/loop.ts` (removal check in `score`'s `observed`; a removed dish still on a plate fails that meal)
- Modify: `apps/planner/server/core/score.ts` (`wantText` names removals; what was asked beats standing rules for that meal)
- Modify: `apps/planner/server/core/cycle.ts` ("Step 1, a touch change": claim check before `text(...)`)
- Test: `apps/planner/server/core/oneMeal.test.ts` (new)

**Interfaces:**
- Consumes: `packedByWhere` (Task 3).
- Produces: `Touch = { date; meal; want; remove: string[] }` (`remove` defaults `[]`); `Target.remove?: string[]` in `plan.ts`; `export function removedStill(meals: readonly PlannedMeal[], targets: readonly Target[]): string[]` in `loop.ts` (one finding per removed dish still on any plate of that meal, matched with `catalog.norm`); `export function unsavedClaims(words: string, removed: readonly { meal: string; dish: string }[], after: readonly PlannedMeal[]): string[]` and `export function rowsWords(changed: readonly PlannedMeal[], removed: readonly { meal: string; dish: string }[]): string` in `cycle.ts`. Lane 3 (Task 6) consumes `Touch.remove` and the claim check.

- [ ] **Step 1: Write the failing tests.**
  - `Manish's Saturday: no egg curry, no separate egg, steamed rice for dad`: Saturday 2026-12-12 Lunch rows from the family-b fixture (Egg Satti Soru, Egg curry, each person's boiled eggs). Fake read touch `{ date: "2026-12-12", meal: "Lunch", want: "steamed rice for father-in-law; no egg curry, no boiled eggs", remove: ["Egg curry", "Boiled eggs"] }`; fake plan first returns egg curry still on two plates. Expect: `removedStill` names Egg curry; the loop revises; the saved meal has no plate with Egg curry or Boiled eggs; `father-in-law`'s plate has Steamed rice; Sunday's lunch rows unchanged.
  - `the reply never claims what was not saved`: fake reply words "Removed the egg curry and boiled eggs" while the saved rows still hold Egg curry (revise rounds exhausted) → `unsavedClaims` returns `["Egg curry"]` and the sent message is `rowsWords(...)`, not the model's words.
  - `packed only where routine.where says`: Saturday plates returned with `packed: true` for `self` and `husband` → saved unpacked.
  - `no failure when the removed dish is not there` (Review Focus 3): remove "Egg curry" from a meal with none → no finding, no revise, reply makes no removal claim.
- [ ] **Step 2: Run** `bun test server/core/oneMeal.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Read paragraph: a removal ("no need for X", "skip X", "no X") applies to every plate X is on at that meal unless a person is named for the removal itself; `remove` lists them and `want` names them. In `planLoop`, add `removedStill(current, i.targets)` to `observed`; `mayChange` treats a meal with such a finding as failing. `wantText` adds "Removed here: X, Y — never on any plate of this meal; what they asked beats standing needs for this meal only." In `message()`, compute `removed` from the touches and run `unsavedClaims(done.words.message, removed, planAhead(next, today))`; on a non-empty result log it and use `rowsWords`.
- [ ] **Step 4: Run** `bun test server/core/oneMeal.test.ts server/core/loop.test.ts server/core/liveRun1208.test.ts server/core/edits.test.ts` → PASS.
- [ ] **Step 5: Live cases** (3/3): `cg-steamed-rice` (Manish's exact words) → Saturday Lunch: no plate has egg curry or boiled eggs; `father-in-law` has steamed rice; reply claims nothing absent from rows; no plate packed. `cg-clear-words` ("Saturday lunch: no egg curry and no boiled eggs for anyone…") → same.
- [ ] **Step 6: Commit** → `fix(planner): a removal takes the dish off every plate; replies match the rows`.

---

### Task 6: This time, from now on, or ask (Lane 3, part 6)

**Files:**
- Create: `apps/planner/server/core/keep.ts`
- Modify: `apps/planner/server/core/read.ts` ("Feedback on the plan" paragraph; touch `keep`; schema)
- Modify: `apps/planner/server/core/householdStore.ts` (`SetupState.choice?: PendingChoice | null`)
- Modify: `apps/planner/server/core/cycle.ts` (after Step 1: hold back standing needs for `unclear`, set `choice`, settle it on the next reply; append the keep line)
- Modify: `apps/planner/server/core/routes.ts` (`/api/tell` body adds `question` + `options` when a choice is pending)
- Test: `apps/planner/server/core/keep.test.ts` (new)

**Interfaces:**
- Consumes: `Touch.remove`, `unsavedClaims`, `rowsWords` (Task 5); `findPerson` (Task 4).
- Produces: `Touch.keep: "this_time" | "from_now" | "option" | "unclear"` (default `"this_time"`). `type PendingChoice = { question: string; options: [string, string]; need: NeedUpsert /* the standing need held back */; asked: string }`. In `keep.ts`: `export function keepLine(k: { keep: Touch["keep"]; weekday: string; meal: string }): string` → exact copy from Global Constraints; `export function choiceFor(t: Touch, weekday: string): PendingChoice["options"]` → `["Just this <Weekday>", "Every <Weekday>"]`; `export function settleChoice(c: PendingChoice, fresh: ChatLine[], read: ReadResult): "always" | "once"`.

- [ ] **Step 1: Write the failing tests.**
  - `"just make steamed rice for dad on saturday" changes this Saturday only`: fake read touch keep `this_time`, no need upsert → no new need on `father-in-law`; message ends with "Changed this Saturday only."
  - `the model saves a need for a this_time touch` (the live failure): fake read returns keep `this_time` **and** a need "steamed rice for father on Saturdays" → code drops that need; nothing standing saved.
  - `"Fridays are always rolls" is from now on`: keep `from_now` + need with days Fri → need saved; line "Saved: every Friday from now on."
  - `unclear asks with two options`: keep `unclear` + a need → the touch is planned now, the need is not saved, `setup.choice` set, tell body has `question` and `options: ["Just this Saturday", "Every Saturday"]`. Next reply "Every Saturday" → need saved, `choice` null. Next reply "ok what's for dinner" → `choice` null, nothing saved.
  - `choice answered after the Saturday passed` (Review Focus 5): need saved; no past-day rows re-planned.
- [ ] **Step 2: Run** `bun test server/core/keep.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Prompt: three kinds read per request; "unclear" when the words do not settle it; quotes are the family's words. Code: for each touch with keep `this_time` or `unclear`, drop needs upserts with the same meal and weekday from `r.changes.needs` before `checked(...)`; keep the dropped one as `PendingChoice.need` for `unclear`. `settleChoice` matches the reply to an option (case-insensitive prefix) else `"once"`.
- [ ] **Step 4: Run** `bun test server/core/keep.test.ts server/core/oneMeal.test.ts server/core/feedback.test.ts` → PASS.
- [ ] **Step 5: Live cases** (3/3): `cg-steamed-rice-keep` → keep `this_time`, no standing need on dad; `gen-phulka-friday` ("phulka with paneer on Friday") → this_time; `gen-fridays-rolls` ("Fridays are always rolls") → from_now with Fri.
- [ ] **Step 6: Commit** → `feat(planner): each request is this time, from now on, or asked`.

---

### Task 7: Options on the dish list, rotated in (Lane 3, part 6)

**Files:**
- Modify: `apps/planner/server/dishBook.ts` (`addOption`, `dueOptions`)
- Modify: `apps/planner/server/core/read.ts` (`options` output), `apps/planner/server/core/cycle.ts` (save options), `apps/planner/server/core/plan.ts` (`PlanInput`), `apps/planner/server/core/app.ts` (wire `dueOptions`)
- Test: `apps/planner/server/dishBook.test.ts`, `apps/planner/server/core/keep.test.ts`

**Interfaces:**
- Consumes: `keepLine` (Task 6).
- Produces: read output `options: { dish: string; meal: string; weekdays: string[]; every_days: number | null; quote: string }[]`. `export function addOption(db: Db, o: { dish: string; meal: string; weekdays: string[]; everyDays: number | null; said: string }, by: string): LibraryDish` — writes the **existing** `library` row (`frequency` = `"every:<n>d"`, default `OPTION_GAP_DAYS = 14`; `days` JSON; `said` = family quote). `export function dueOptions(db: Db, date: string, meal: string, history: readonly PlannedMeal[]): string[]` — option dishes for that weekday and meal not eaten within their gap.

- [ ] **Step 0: GATE (spec call 3).** Finding from planning: `make_plan` in `server/core/plan.ts` reads the library only through `dishNotes(db)` (`dishBook.ts`: rated/disliked rows, as notes); the library's `frequency`, `days` and `said` columns are not read by the plan, and `household_dishes` is read only by `server/legacy/`. So no existing store feeds options to the plan today. **Stop and report to the owner** before adding `dueOptions` as a plan input (proposed: one more `PlanInput` list, `options: string[]`, shown per target as "an option for this meal, due"). Continue only on their go.
- [ ] **Step 1: Write the failing tests.**
  - `"Add this rice for Saturday lunch option" is an option, not a rule`: fake read options `[{ dish: "Egg Satti Soru", meal: "Lunch", weekdays: ["Sat"], every_days: null, quote: "Add this rice for Saturday lunch option" }]` → a library row with `frequency "every:14d"`, `said` = Manish's words; no household need created; line "Added to your Saturday lunch options."
  - `"khichdi sometimes on Sundays"` → option for Sunday.
  - `dueOptions rotation`: Satti Soru eaten 2026-12-12 → not due 2026-12-19, due 2026-12-26.
  - `an option due on a day eaten out waits` (Review Focus 4): Saturday lunch `off` eat_out → not placed on another day; due next Saturday.
- [ ] **Step 2: Run** `bun test server/dishBook.test.ts server/core/keep.test.ts` → FAIL.
- [ ] **Step 3: Implement** `addOption`, `dueOptions`, the read's `options` paragraph (an option = "as an option", "sometimes", "add to the options"), saving in `message()`, and the plan prompt line for a due option per target.
- [ ] **Step 4: Run** the same tests → PASS.
- [ ] **Step 5: Live cases** (3/3): `cg-satti-option` (reel + "Add this rice for Saturday lunch option") → option row, no need, quote is Manish's words; `gen-khichdi-sometimes` ("khichdi sometimes on Sundays") → option; `cg-next-week` (op `plan`, 2026-12-14..20 then ..27 on the state after part 6) → Satti Soru not on both Saturdays; when it comes, no egg curry or boiled eggs at that meal and `father-in-law` has steamed rice (needs Task 8's pairing; run this case again at the end of Task 8).
- [ ] **Step 6: Commit** → `feat(planner): options go on the dish list and rotate in`.

---

### Task 8: Pairings travel with a dish; saved rules can be seen and undone (Lane 3, part 6)

**Files:**
- Modify: `apps/planner/server/core/read.ts` (pairing as a need with `when`; `rules_asked`)
- Modify: `apps/planner/server/core/keep.ts` (`savedRulesText`, pairing line)
- Modify: `apps/planner/server/core/cycle.ts` (answer `rules_asked` from code)
- Test: `apps/planner/server/core/keep.test.ts`

**Interfaces:**
- Consumes: `keepLine`, `PendingChoice` (Task 6), `dueOptions` rows (Task 7).
- Produces: a pairing is a household need with `when: [<dish words>]` (the existing `NEED_RULES` mechanism, `holdsFor` in `types.ts`) — no new store. `ReadResult.rulesAsked: { weekday: string | null; meal: string | null } | null`. `export function savedRulesText(h: Household, options: LibraryDish[], q: { weekday: string | null; meal: string | null }): string` — each standing need and option for that day/meal with its `said.quote`, numbered, ending "Say which to remove." Removing uses existing `needs.remove` / a library option removal (`removeOption(db, key, by)` in `dishBook.ts`).

- [ ] **Step 1: Write the failing tests.**
  - `the pairing is saved with the dish`: Manish's "since the satti soru already has egg in it" read as pairing need `{ node: "household", text: "When there is Egg Satti Soru, no egg curry or boiled eggs, and steamed rice for Appa", when: ["satti soru"] }` with keep `unclear` → asked first; on "Every time" saved; reply "Saved: whenever Egg Satti Soru is made, no egg curry or boiled eggs, and steamed rice for dad".
  - `"what have you saved for Saturdays?"` → `savedRulesText` lists the Satti Soru option and the pairing, each with the family's quote; the model's reply words are not used for this list.
  - `a quote that is the Butler's paraphrase is replaced`: a saved `said.quote` not found in any family line is replaced with the family line's shortest span containing the dish (code check in `attributeQuotes`'s caller).
- [ ] **Step 2: Run** `bun test server/core/keep.test.ts` → FAIL.
- [ ] **Step 3: Implement** prompt + `savedRulesText` + `removeOption` + the quote check.
- [ ] **Step 4: Run** `bun test server/core/keep.test.ts server/dishBook.test.ts` → PASS.
- [ ] **Step 5: Live cases** (3/3): `cg-pairing` (Manish's sentence) → pairing need with `when` naming satti soru (or a choice asked); `cg-saturday-rules` ("what have you saved for Saturdays?") → lists them; re-run `cg-next-week` → passes.
- [ ] **Step 6: Commit** → `feat(planner): what goes with a dish travels with it; saved rules listed and removable`.

---

### Task 9: e2e on a local stack, version 5.3.2, CHANGELOG (last)

**Files:**
- Modify: `apps/planner/package.json`, `apps/planner/flock.app.json` (`"version": "5.3.2"`), `apps/planner/CHANGELOG.md` (`## 5.3.2`). Do not touch `catalog.json` or tags.
- Test: `apps/planner/evals/eval-e2e.ts` run (fake numbers)

- [ ] **Step 1: Run every task's live cases once more**, 3 runs each: `bun evals/live-families.ts --case <all ids from Tasks 2–8>` → all 3/3.
- [ ] **Step 2: Run the touched test files only** (`restart`, `setup`, `firstPlan`, `boxes`, `plates`, `slots`, `people`, `edits`, `profile`, `oneMeal`, `loop`, `liveRun1208`, `keep`, `feedback`, `dishBook`) → PASS. No full suite, no whole-server tsc.
- [ ] **Step 3: e2e on a local test stack** (port other than 35625, fake phone numbers only): a restart, Navi's voice note, Manish's two Saturday messages, a week plan. Record what was sent.
- [ ] **Step 4: Bump to 5.3.2 and write the CHANGELOG** entry: one bold line per part (restart, boxes, one person one entry, changing one meal, this time / from now on / option), plain words as in 5.3.1's entry.
- [ ] **Step 5: Commit** → `chore(planner): 5.3.2`. Then hand to the owner to test on the local stack. No PR until they have.

---

## Self-review notes

- Spec coverage: part 1 → T2; part 2 → T3 (incl. call 6); part 3 → T4 (call 5; cleanup stays manual); part 4 → T5; part 6 → T6 (kinds, ask, reply line), T7 (options, call 3 gate), T8 (pairings call 4, rules listed/undone, own quotes); tests section → T1 harness + per-task live cases + T9 e2e; call 2 → T6 (`question` + `options`, `setup.choice`). Part 5 out.
- Open by design: the "I also take my four eggs" placement may be prompt-only (T4 Step 1 says how to decide); the option plan input waits on the owner (T7 Step 0).

---

### Task 10: Grocery accounts — every adult connects their own (added 8 Dec by the owner; runs after Task 8, before Task 9)

Owner's words (8 Dec): "it connected only Jaya's account. It didnt ask Navi … Can we keep that as a check, that both of them should have connected their primary grocery accounts". Family-c (Esha/Sameer): grocery apps never offered.

**Files:** `apps/planner/server/core/setup.ts` (grocery steps), `server/setupFocus.ts`, `server/core/cycle.ts` (`feedbackAt`, ~line 397), `server/family.ts` / house store (`connected_apps` per person), `server/core/routes.ts` (tell body), tests `server/core/grocery.test.ts` (new); live cases in `evals/families/cases.ts`.

**Interfaces:**
- Produces: connections stored per person: `{ app: GroceryApp; person: string /* tree id */ }[]` beside the old `connected_apps` (old list still loads; an old house-level connection is attributed to whoever connected it if known, else to the owner). `adultsToConnect(stored, connections, named): string[]` — the adults (owner + spouse, the planning adults the setup already knows: `shareWith`-style) with no connected primary app.
- The setup is not done while any planning adult has no connected primary grocery account and has not said no for themselves.

- [ ] **Step 1: Failing tests (family's words first).**
  - `Esha's snack question is not plan feedback`: firstPlan set; read with no touches, no plan_ok for "Tell me some healthy snack i can take while going for movie" → `feedbackAt` stays null.
  - `real feedback sends the grocery question as its own message`: a plan comment → `feedbackAt` set; the tell body carries a code-worded question "Which apps do you order groceries on? Zepto, Blinkit, Instamart, BigBasket or Amazon" to be sent (like the plan's `post_message`), not left to the Butler.
  - `Jaya connected, Navi is asked for his own`: house with Zepto connected by Jaya (`self`); a line from Navi (`husband`) after the grocery step → status step `connect_own` for Navi: "Jaya's Zepto is connected. Want to connect your own Zepto too?"; his "no"/"use hers" is saved for him and never asked again; Jaya is never asked again.
  - `the check holds the setup open`: setup not `done` while an adult has neither connected nor declined.
  - `one next-day nudge`: grocery step open, no reply for a day → exactly one nudge, never a second.
- [ ] **Step 2–4:** implement; run `bun test server/core/grocery.test.ts server/core/setup.test.ts server/core/restart.test.ts` → PASS.
- [ ] **Step 5: Live cases** (3/3): `lh-snack-not-feedback` (family-c-like fixture, cut down, no phones), `hb-navi-own-zepto` (family-a, Navi speaks after the grocery step).
- [ ] **Step 6: Commit** → `feat(planner): every planning adult connects their own grocery account`.

### Task 11: One person's own easy dish by default; the family can ask for one meal for all (added 9 Dec by the owner)

Owner, 9 Dec: "one meal for the whole table v/s different items that are made from same base or is easy to prepare is itself a family preference. Families would typically say that." … "Lets go with a default. And let the family override it with feedback. Lets start with a separate dish that's easier to make as default."

**Files:** `apps/planner/server/core/{types,read,edits,keep,cycle,loop,plan}.ts` and their tests; `evals/families/cases.ts`.

- Default (nothing saved): today's behaviour — when one person cannot eat a meal's dish, they get one more dish that is easy to make (same base where possible) on their plate only; the plate guard (`keepPlatesBut`) keeps everyone else's plate. The plan prompt's wording says "easy to make" plainly.
- The family can say they eat one meal together ("we all eat the same thing", "don't make separate food for dad, change the meal") → saved as a household preference (a structured field on the household routine, not free text only), through the read as a from-now-on request, with a code-worded "Saved:" line, listed in the rules list and removable by number like any rule. The reverse ("separate dish for dad is fine") sets it back.
- With one-meal saved: the plan prompt asks for dishes everyone at the meal can eat; a code-found hard-need break re-plans the whole meal (the plate guard is off for that household); no plate gets a dish only for one person unless the family asked for it in this message.
- No setup question (owner: default, override by feedback).
- Tests (bun:test, fake model): default keeps the others' plates and adds the person's dish; one-meal saved → a hard break revises every plate; saved line wording; rules list shows it and removing it restores the default.
- Live cases (3/3 on flock-balanced): `gen-one-meal-pref` ("we all eat the same food, don't make a separate dish for anyone") → preference saved + Saved line; `cg-no-egg-yash` and `cg-pairing` still pass (default unchanged).
- Commit: `feat(planner): one person's own easy dish by default; one meal for all when the family says so`.

### Task 12: Hard needs checked against what a dish contains (added 9 Dec by the owner)

Owner, 9 Dec: "I thought we are maintaining a catalog with dish & ingredient list." Finding: `kinds.json` has ingredients for all 726 catalog dishes (`catalog.ts ingredientsOf`), and the `library` table has `contains`/`contains_read` (legacy planner filled them; 5.x writes `[]`), but `hardNeedBreakList` (loop.ts) matches the "no X" foods against dish NAMES only, so "Plain omelette" or "Egg Satti Soru"-style dishes without the word slip through. Instagram reel links give no caption to a fetch (login wall): a reel dish's contents come from the family's words or the model.

**Files:** `apps/planner/server/core/{loop,catalog,cycle,read,edits}.ts`, `apps/planner/server/dishBook.ts` (+ schema only if a column is truly needed; prefer the existing `contains`/`contains_read`), tests, `evals/families/cases.ts`.

- What a dish contains, in this order, the first that knows wins: (1) the family's own words about the dish ("satti soru has egg in it", "no egg in our pongal") saved on the dish's library row with their quote; (2) the catalog's ingredient list for a dish it knows by name or aka; (3) a model's list, made ONCE when a dish first enters the family's library or plan without (1) or (2) — one batched structured call per plan run for all such dishes (main ingredients as usually cooked in an Indian home, plus food groups from a fixed list code owns, e.g. egg, meat, chicken, fish, seafood, nuts, peanut, dairy, gluten, onion, garlic, mushroom), kept on the row and never re-asked.
- `hardNeedBreakList`: a "no X" food breaks a plate when the dish's NAME has it (today) OR what the dish contains has it (ingredient word or food group, matched with the same singular/word rules; "nuts" matches the nuts group). Still code; still only plain "no X" hard needs (conditional ones stay with the scorer).
- A family correction to a dish's contents changes the row, is said back in a code-worded line, and a break it reveals is revised at the next plan of that meal (not a re-plan of the whole range).
- No web fetching of links. Model failure → no contents saved (retried next run), the name check still runs.
- Tests: "Plain omelette" on a no-eggs plate breaks via catalog; a non-catalog dish with model-listed egg breaks; family words override the model ("no egg in it" → no break); "no nuts" vs "Kaju curry" via the nuts group; model called once per new dish across two runs.
- Live cases (3/3): `cg-no-egg-yash`, `cg-pairing` still pass; new `cg-satti-has-egg` ("satti soru has egg in it") → contents saved on the dish; next plan with Satti Soru keeps it off dad's plate.
- Commit: `feat(planner): hard needs checked against what a dish contains`.
