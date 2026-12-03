# Meal Planner 5: live-run fixes, implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the 2 Dec live run's planner failures: setup stalls, silent plan rewrites, contradicting needs, the repeat question,
and the missing share signal. Every fix keeps v5's rule: the model judges meaning, code only stores.

**Architecture:**
- Most changes are prompt text in `server/core/read.ts`, `reply.ts`, `score.ts`, `decide.ts` and the two skills.
- Code changes are plumbing only:
  - a `said`-only upsert is not a change;
  - a new read field `plan_range`;
  - revise scoped to needs this message changed;
  - reply questions stored;
  - `usable` and `share_with` in the setup status.
- Calendar and Trip get the same share signal.

**Tech Stack:** TypeScript, Bun (`bun test`), Hono, the app-kit model calls (`ask`).

**Spec:** `apps/planner/docs/2026-12-02-v5-live-run-fixes.md` (with `v5-core.md`). Flock's half:
`docs/superpowers/specs/2026-12-02-family-share-and-chat-fixes-design.md` in the Flock repo.

## Global Constraints

- No code check on meal meaning. Nothing under `server/legacy/` is imported or revived.
- Prompts stay in v5's voice: plain words, no dashes as pauses, never mention scores, rules or ids to the family.
- No migration of existing households (fresh setup for re-tests).
- Order history is imported whole; no filtering.
- Planner version: `5.0.0-beta.5` (stage builds are betas). Family Calendar `3.5.2`, Trip Planner `0.10.9`.
- Run only the named test files (`bun test <path>` from `apps/<app>`), never the whole repo suite.
- Branch: a build branch off `origin/stage` (`fix/planner-v5-live-run`); PRs go to `stage`. No PR before the owner has tested
  the build.

## Review Focus

1. **A message that is both approval and a change** ("looks good, just swap Friday breakfast"): expect the swap applied,
   `plan_ok` false, no rest-of-week. Pinned in Task 2 (fake-model test `approval with a swap is not settled`).
2. **`plan_range` overlapping planned and approved days** ("till next Saturday" when Thu to Sat are planned): only unplanned
   days are planned, approved meals unchanged. Pinned in Task 2 (`plan_range fills gaps only`).
3. **A need changed by this message that breaks an already-shown meal:** that meal may be revised and the message says so.
   An old unmet need never rewrites it. Pinned in Task 3 (both directions).
4. **A message that is only about something else** (school, WhatsApp) right after a plan: no plan, score or revise call, no
   message. Pinned in Task 1 (`said-only lines run no plan`).
5. **`share_with` for a household with no spouse** (one person, or parents only): an empty or non-spouse list, never an error.
   Pinned in Task 8.

---

### Task 1: A stored quote alone is not a change

**Files:**
- Modify: `apps/planner/server/core/edits.ts` (`changesAnything`)
- Test: `apps/planner/server/core/edits.test.ts`, `apps/planner/server/core/museGlow.test.ts` (new)

**Interfaces:**
- Produces: `changesAnything(c: Changes): boolean`. Same signature; it ignores a tree upsert whose only content beyond
  `id`, `kind`, `name` and `parent` is `said`.

- [ ] **Step 1: Write failing tests**
  - In `edits.test.ts`, `said-only upsert is no change`:
    `changesAnything({ tree: { upsert: [{ id: "household", kind: "household", name: "Household", parent: null, said: [{ quote: "Can we setup the school reminders", by: "Shiva" }] }] } })`
    is `false`. The same with `about: ["School"]` added is `true`.
  - In the new `museGlow.test.ts` (fake model, `boot` from `../testkit`, the style of `realRun8.test.ts`),
    `said-only lines run no plan`:
    - a household with Thu to Sat planned;
    - `tell` with "Can we setup the school reminders" and a fake read that returns only the said upsert;
    - the model log has only `read`: no `plan`, `score`, `revise` or `reply` calls; `message` is null; the quote is stored on
      the node.
- [ ] **Step 2: Run them and see them fail**
  - Run: `bun test server/core/edits.test.ts server/core/museGlow.test.ts`
  - Expected: FAIL on both.
- [ ] **Step 3: Implement** the check in `changesAnything`. `applyChanges` still stores the quote.
- [ ] **Step 4: Run them and see them pass.** The same command. Expected: PASS.
- [ ] **Step 5: Commit**: `fix(planner): a stored quote alone is not a change`.

### Task 2: Approval, more days, one message

**Files:**
- Modify: `apps/planner/server/core/read.ts`: the `plan_ok` paragraph, a new `plan_range` paragraph, `READ_SCHEMA`, and
  `ReadResult` (`planRange`)
- Modify: `apps/planner/server/core/cycle.ts`: `message`, and `planRange(from, days, opts?)`
- Test: `apps/planner/server/core/museGlow.test.ts`, `apps/planner/server/core/read.test.ts` (new: prompt text)

**Interfaces:**
- Produces:
  - `ReadResult.planRange: { from: string; to: string } | null` (parsed from `plan_range`; both ISO dates or null).
  - `planRange(from: string, days: number, opts?: { fillOnly?: boolean }): Promise<RangeResult>`. With `fillOnly`, the
    targets are only the slot-days with no saved plan.

- [ ] **Step 1: Write failing tests**
  - `read.test.ts`, `plan_ok wording`: `READ_SYSTEM` contains `"looks good to go"`, `"go with this for now"` and
    `"we'll decide on Saturday"`. The schema has `plan_range` with `from` and `to`.
  - `museGlow.test.ts`:
    - `approval with a question settles and plans the week`: the fake read returns `plan_ok: true`, a said upsert and nothing
      else, for "The meal plan is good. Can I share this with my wife". Then `setup.settledAt` is set, `planRange` runs for the
      rest of the setup week in the same tell, and the result is one `message`.
    - `approval with a swap is not settled`: the fake read returns `plan_ok: false` and one touch. Then `settledAt` stays null
      and only the touched meal is planned.
    - `plan_range fills gaps only`: Thu 3 to Sat 5 Dec planned. The fake read returns `plan_range: { from: "2026-12-03", to:
      "2026-12-12" }`. Then the plan step's targets are only dates 6 to 12 Dec, the Thu to Sat dishes are unchanged, and there's
      one `message` showing the whole plan from today.
- [ ] **Step 2: Run and see them fail.**
  - Run: `bun test server/core/read.test.ts server/core/museGlow.test.ts`
  - Expected: FAIL.
- [ ] **Step 3: Read prompt**, in `read.ts`:
  - Rewrite the `plan_ok` paragraph to the spec's §1: true with a non-meal ask in the same lines; true for "go with this for
    now" or "we'll decide on Saturday", with nothing else saved from those words; false with any change to a planned meal.
  - Add the `plan_range` paragraph (spec §2). Dates come from the calendar, like every other date.
- [ ] **Step 4: Cycle**, in `cycle.ts`:
  - The setup week runs in the turn that sets `plan_ok`, after any touch change, whatever `toPlan` is.
  - `planRange` gets `fillOnly`.
  - `r.planRange` calls `planRange(from, days, { fillOnly: true })`.
  - When more than one of these ran, the turn's `message` is one `messageText` of the whole plan from today (`planAhead`),
    with the reply words of the last step.
- [ ] **Step 5: Run and see them pass.** The same command. Expected: PASS.
- [ ] **Step 6: Commit**: `feat(planner): approval with a question moves setup on; plan_range fills the asked days`.

### Task 3: Revise only for needs this message changed

**Files:**
- Modify: `apps/planner/server/core/loop.ts` (`LoopInput`, `revisable`), `apps/planner/server/core/cycle.ts` (`planAndReply`
  callers)
- Test: `apps/planner/server/core/loop.test.ts`

**Interfaces:**
- Produces:
  - `LoopInput.changedNeeds: Set<string> | null`. `null` means a new plan, where every unmet need may revise.
  - `revisable` keeps a meal for an unmet need only when `changedNeeds` is `null` or holds that need's id.
- Consumes: the need ids the read and verify upserted or removed this message. Computed in `cycle.ts` from `r.changes` and
  the verify corrections (`needs.upsert[].id`, `needs.remove`); newly added needs get their saved ids after `applyChanges`.

- [ ] **Step 1: Write failing tests**, in `loop.test.ts`:
  - `old unmet need never rewrites a shown meal`: `changedNeeds = new Set()`, the scorer says need `milk-daily` is not met at
    Thu Lunch, no targets. Then no `revise` call, and the plan is unchanged.
  - `need changed now may revise`: `changedNeeds = new Set(["sat-dinner"])`, the scorer says `sat-dinner` is not met at Sat
    Dinner. Then Sat Dinner goes to `revise` with the scorer's why.
- [ ] **Step 2: Run and see them fail.** Run: `bun test server/core/loop.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add the field and filter. `planRange` passes `null`; `message` passes the set.
- [ ] **Step 4: Run and see them pass.** Run: `bun test server/core/loop.test.ts server/core/realRun8.test.ts
  server/core/feedback.test.ts`. Expected: PASS. Feedback that writes a rule still fixes the untouched meal it breaks.
- [ ] **Step 5: Commit**: `fix(planner): an old unmet need never rewrites a shown meal`.

### Task 4: The read's needs, and the verify step: merge, ask on a clash, never delete their words

**Files:**
- Modify: `apps/planner/server/core/read.ts`: `NEED_RULES`, the "Feedback on the plan" paragraph, `VERIFY_SYSTEM`
- Test: `apps/planner/server/core/read.test.ts`, `apps/planner/scripts/replay-read.ts` (checks, below)

**Interfaces:** prompt text only. `question` (already in the schema) carries the clash question.

- [ ] **Step 1: Write failing tests** (prompt content, in v5's style). `read.test.ts`, `need rules`:
  - `NEED_RULES` names shopping facts (how often bought, running low, order history) as never needs.
  - The feedback paragraph says a wish about a planned meal is a touch only, unless the words say always or from now on.
  - It says to upsert the existing need's id with merged words, never a second need for the same people, meal and days.
  - It says a contradiction it can't settle is one `question` naming both, with neither part saved.
  - `VERIFY_SYSTEM` says it never removes what the family said, and removes only duplicates and shopping facts.
- [ ] **Step 2: Run and see them fail.** Run: `bun test server/core/read.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prompt text** to spec §4, §5 and §6, with the run's own examples:
  - "phulka with paneer butter masala on Friday" is a touch;
  - "Saturday dinner is saved as phulka with matar masala. Should Saturday dinner be something different instead, from now
    on?" is the clash question;
  - "Milk comes about every day" is never a need.
- [ ] **Step 4: Run and see them pass.** Expected: PASS.
- [ ] **Step 5: Replay on a real model** (no commit of results). Do Task 9 Step 1 (the fixture) first.
  - Add `museglow` to `scripts/replay-read.ts`'s families, with the checks below as its fact table.
  - Run: `bun scripts/replay-read.ts --family museglow`.

  Its check list:
  - The three approvals read as `plan_ok`.
  - "till next Saturday" gives `plan_range` 2026-12-03 to 2026-12-12.
  - School, class and WhatsApp lines give no changes.
  - The Zepto summary gives no need.
  - Friday and Saturday dinner end as at most one need each, or as one clash question.
  - "We will decide it on Saturday" gives `plan_ok` and no need.
  - The verify step removes nothing for that line.

  Expected: every check passes. Rewrite the prompt and run again until it does.
- [ ] **Step 6: Commit**: `fix(planner): needs merge, a clash is asked, verify keeps the family's words`.

### Task 5: Ask once

**Files:**
- Modify: `apps/planner/server/core/reply.ts` (`ReplyInput.asked`, `REPLY_SYSTEM`, `replyPrompt`),
  `apps/planner/server/core/cycle.ts` (`replyWords`, `setup.questions`)
- Test: `apps/planner/server/core/museGlow.test.ts`

**Interfaces:**
- Produces: `ReplyInput.asked: string[]`, the text of every question in `setup.questions` (open or closed), most recent last.
  The reply's `question`, when present, is appended to `setup.questions` as `{ text, at }`.

- [ ] **Step 1: Write a failing test**, `reply question is stored and shown next time`:
  - The fake reply returns question Q. Then `setup.questions` ends with Q.
  - On the next tell, the reply prompt's user text contains Q under a heading `Questions already asked`.
  - `REPLY_SYSTEM` says never ask again about anything under that heading, or anything the family accepted for now.
- [ ] **Step 2: Run and see it fail.** Run: `bun test server/core/museGlow.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the input, the store and the prompt lines.
- [ ] **Step 4: Run and see it pass.** Expected: PASS.
- [ ] **Step 5: Commit**: `fix(planner): the reply sees its earlier questions and never asks again`.

### Task 6: Staples repeat by design

**Files:**
- Modify: `apps/planner/server/core/score.ts` (`SCORE_SYSTEM`), `apps/planner/server/core/decide.ts` (the variety question's
  state text)
- Test: `apps/planner/server/core/realRun8.test.ts` style assertion in `museGlow.test.ts`

- [ ] **Step 1: Write a failing test**, `staples are expected repeats`:
  - `SCORE_SYSTEM` and the decide variety state both say that dishes named in a meal's usual words (phulka, roti, rice) repeat
    on that meal by design and are never a variety failure.
  - The decide variety state for the museGlow household contains Dinner's usual words.
- [ ] **Step 2: Run and see it fail.** Expected: FAIL.
- [ ] **Step 3: Write the text.**
- [ ] **Step 4: Run and see it pass.** Expected: PASS.
- [ ] **Step 5: Commit**: `fix(planner): a meal's own staples are never a variety failure`.

### Task 7: The Butler's instructions

**Files:**
- Modify: `apps/planner/skills/planner/instructions.md`, `apps/planner/skills/planner-setup/instructions.md`
- Test: `apps/planner/server/manifest.test.ts` (or the skill text test it uses)

- [ ] **Step 1: Write a failing test** (skill text):
  - Both skills say a `message` from `tell` is sent in that turn, word for word, also when the turn is about something else.
  - `planner` says a question about the plan in any chat (the DM or the Family group) goes to `tell`, and never `api` to read
    the planner's data.
  - `planner-setup` drops any line that tells the Butler to ask "who else eats".
- [ ] **Step 2: Run and see it fail.** Expected: FAIL.
- [ ] **Step 3: Edit the skills.**
- [ ] **Step 4: Run and see it pass.** Expected: PASS.
- [ ] **Step 5: Commit**: `fix(planner): the Butler sends every plan message and asks the app about the plan`.

### Task 8: `usable` and `share_with`, in all three household apps

**Files:**
- Modify:
  - `apps/planner/server/core/setup.ts` (`SetupStatus.usable`)
  - `apps/planner/server/setupFocus.ts` (`SetupFocus.usable`, `SetupFocus.share_with`)
  - `apps/planner/flock.app.json` (`"family": { "shareReason": "so you both can plan the weekly meals together" }`)
- Modify:
  - `apps/family-calendar/server/setup.ts` (`setupStatus` returns `usable`, `share_with`)
  - `apps/family-calendar/flock.app.json` (`"family": { "shareReason": "so you both get reminders from the family calendar" }`)
- Modify:
  - Trip Planner's setup status (`apps/trip-planner/server/setup/routes.ts`)
  - `apps/trip-planner/flock.app.json` (`"family": { "shareReason": "so they can look at the plan too" }`)
- Test: `apps/planner/server/core/setup.test.ts`, the calendar's and trip's setup tests

**Interfaces:**
- Produces (the contract with Flock's F1): the status body
  `{ done, focus, act_now?, usable?: boolean, share_with?: { name: string; relation: string }[] }`.
- Planner:
  - `usable` = `!!setup.settledAt`.
  - `share_with` = the tree's person nodes, leaving out the person talking (`setup.chat` speaker), anyone named in
    `routine.cooks` and anyone with `presence.usuallyHome === false`. Each is `{ name, relation: node.id }`, with ids `wife`,
    `husband`, `spouse` or `partner` first.
- Calendar: `usable` = at least one event saved. `share_with` = `[]` (it doesn't hold the spouse; Flock falls back).
- Trip: `usable` = a plan with at least one day saved. `share_with` = the trip's travellers other than the owner, relation
  `"traveller"`.

- [ ] **Step 1: Write failing tests**:
  - Planner status for the museGlow household after `settledAt`: `usable: true`, and
    `share_with[0] = { name: "Ankita", relation: "wife" }`; "the cook" absent.
  - Before `settledAt`: `usable: false`.
  - A one-person household: `share_with: []`.
  - Calendar: `usable` false with no events, true with one.
  - Trip: travellers listed.
- [ ] **Step 2: Run and see them fail.**
  - Run: `bun test server/core/setup.test.ts` in each app dir.
  - Expected: FAIL.
- [ ] **Step 3: Implement**, with the manifest entries.
- [ ] **Step 4: Run them and the app check.**
  - Run: `bun test …` and `bun run check` in each app dir.
  - Expected: PASS. The check accepts the `family` key, or the Flock spec's Task 1 adds it to app-kit's schema first.
- [ ] **Step 5: Commit**: `feat(apps): usable and share_with in the setup status; each household app's share reason`.

### Task 9: The museGlow fixture, the evening-reminder cause, release

**Files:**
- Create: `apps/planner/server/core/fixtures/museglow-2dec.json`. The run's Butler DM lines 13:05 to 14:19 and Family group
  lines 14:12 to 14:21 in the `[{ who, text }]` shape, from the staging copy. Phone numbers become `+910000000001`, emails
  `owner@example.com`.
- Modify: `apps/planner/CHANGELOG.md`, `apps/planner/flock.app.json` and `package.json` versions, `apps/planner/ARCHITECTURE.md`
  and `docs/v5-core.md` (the cycle and the read fields)
- Test: `apps/planner/scripts/replay-v5.ts --conv museglow-2dec` (real model)

- [ ] **Step 1: The fixture** (done first: Task 4's replay uses it). Commit it alone: `test(planner): the 2 Dec muse-glow run as a fixture`.
- [ ] **Step 2: The evening reminder.**
  - Find what started the 13:50 "Evening reminder" run right after the Zepto connect.
  - If the planner's code started it (for example a routine run on `import_order_history` or on `set_shopping_apps`): write a
    failing test that a connect or import starts no reminder run, fix it, and commit.
  - If Flock's scheduler started it: write the finding into the Flock plan's Task 9 notes and change nothing here.
- [ ] **Step 3: End-to-end replay** on a real model. Expected:
  - no repeated question;
  - Thursday dinner keeps phulka;
  - no plan change from the 13:53 line to the end except ones the family asked for;
  - every change comes with a message;
  - the share signal is `usable` right after the first approval.
- [ ] **Step 4: Versions and docs.**
  - Bump: Planner `5.0.0-beta.5`, Family Calendar `3.5.2`, Trip Planner `0.10.9`.
  - CHANGELOG entries.
  - `v5-core.md`: the read fields (`plan_range`), the loop's `changedNeeds`, and the reply's `asked`.
  - Commit: `Meal Planner 5.0.0-beta.5: live-run fixes`.
- [ ] **Step 5: Hand over.** Build the betas for the owner's staging test. Tags are cut only when the PR merges to `stage`.
  No PR until the owner has tested.
