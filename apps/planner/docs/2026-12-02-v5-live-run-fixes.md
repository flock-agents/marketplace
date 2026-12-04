# Meal Planner 5: fixes from the 2 Dec live run

Status: awaiting approval (owner + Yogesh). Builds on `v5-core.md` and keeps its direction: **the model judges, code stores**.
No meal check in code. Every fix below is a prompt, a model input, the Butler's instructions, or plumbing that carries no
meaning.

## Why

On 2 Dec the owner set up Meal Planner 5.0.0-beta.3 from scratch on staging (muse-glow, WhatsApp, Butler DM, then the Family
group). Four things went wrong for him:

1. Setup never got to the grocery apps. He had to ask for Zepto himself.
2. The Butler kept asking about Friday and Saturday dinner after he said "We will decide it on Saturday, let's go with this for
   now".
3. Nothing offered to share the plan with his wife.
4. The plan in the app was not the plan he approved, and the plan the Butler posted in the Family group did not match the app.

Evidence: the run's data (`data/apps/planner/data/app.db`, `data/app-logs/planner.log`, sessions `87268c04` Butler DM and
`ed9cbb99` Family group). Times below are IST.

## Owner decisions (2 Dec)

- "We'll decide on Saturday" means: **go ahead with this plan for now**; the week may change, and the family may change it on
  Saturday through the usual daily check (3 pm and 7 pm). It is acceptance, not a rule, and nothing new is scheduled for it.
- **No filtering of imported orders.** A grocery account's history is imported whole, as today.
- **Share offer wording** (asked by Flock, worded with the app's reason): "Should I share this with Ankita so you both can plan
  the weekly meals together?" Never "who else eats with you": the planner already knows.
- Fixes follow v5: prompts and model inputs, not code checks.

## What happened, and why (in v5 terms)

| # | What the owner saw | Cause |
|---|---|---|
| A | "This looks good", "Looks good to go", "The meal plan is good" never moved setup on | `plan_ok` false each time: the read prompt makes it false when the same lines carry any question ("what next", "can I share this with my wife"). `settledAt` was set only at 13:40, on "let's go with this for now" |
| B | "Create it for the whole week", "till next Saturday" ignored | No read field for a range the family asks for. The rest of the setup week runs only in a turn where `toPlan` is false (`cycle.ts`), which almost never happens (C) |
| C | The plan changed without a message, four times (13:54, 14:07, 14:08, 14:20), during talk about Zepto, school, classes and the Family group | Flock passes its setup chat to `tell`, so every line is read. The read always upserts the node's `said` quote, so `changesAnything` is true for every line, and every line runs plan, score and revise. Revise may rewrite any meal "a need the scorer says is not met names", so standing unmet needs rewrote shown meals. The `message` came back, but the Butler was busy with school setup and did not send it |
| D | Order history became meal rules | The Butler's Zepto summary lines were read as household needs: "Milk comes about every day", "Sprite … pomegranate … come every few days". The scorer failed them ("add milk to the plan for each day"), and revise put pomegranate into Saturday lunch |
| E | Phulka dropped from Thursday dinner | The variety judgement flagged "Phulka three dinners in a row" although phulka is the routine's own staple |
| F | Four contradicting Friday/Saturday dinner needs | Corrections to *this week's* plan ("phulka with paneer butter masala on Friday") were saved as lasting needs (one `hard`). Later answers added new needs beside the old ones instead of changing them |
| G | The loop | The reply asks whenever something still fails after revise, and F guarantees a failure. The verify step then **removed** "decided on the Saturday itself" (planner.log line 1346) |
| H | Family-group plan ≠ app | The group Butler answered "what's the meal plan" by reading the app's data and summarising it itself (dropped dad's paratha on Friday). It never called `tell` |
| I | No share offer | The planner's setup never reached `done` before Ankita joined, so Flock's after-setup family question never fired. The question is also generic (see the Flock spec) |

## Changes

### 1. Approval moves setup on (A)

`read.ts`, the `plan_ok` paragraph:
- True when the lines accept the planned meals as they are, also when they say it with a question or ask that is not about the
  meals ("this looks good, what next?", "the meal plan is good, can I share this with my wife?", "looks good to go").
- True for "go with this for now", "we'll decide on Saturday", "let's see how the week goes": they accept the plan for now.
  Nothing else is saved from those words (no need, no rule).
- Still false when the same lines change, swap or ask about a planned meal.

### 2. More days when the family asks (B)

`read.ts`: a new field `plan_range { from, to } | null`. It's set when the lines ask to plan further ("the whole week", "till
next Saturday", "next week too"), with dates the model works out from the calendar (as with every other date).
`cycle.ts`: after the message is handled, a `plan_range` plans that range through `planRange`, and its message is the turn's
message. The setup week (`restOfSetupWeek`) also runs in the turn that sets `plan_ok`, whatever else the read changed, not only
when nothing changed.

### 3. Only what is about food changes the plan (C)

- **Plumbing, no meaning:** `changesAnything` (`edits.ts`) does not count a node upsert that only adds `said` quotes. The quote
  is still stored.
- `read.ts`: a line that is not about food or meals (school, WhatsApp, classes, sign-ins, sharing, "what can you do") returns no
  changes and no touches. `saved` may note it for the Butler.
- **Which meals may change on a message:** a meal the family has already been shown changes only when the read touched it, or
  when a need **this message** saved or changed is broken there. A need that was already unmet before the message never
  rewrites a shown meal on a later, unrelated message. The design already scopes revise this way ("the scorer is told which
  meals may change"); this narrows it.
- **Butler instructions** (`skills/planner`, `skills/planner-setup`): whenever `tell` answers with a `message`, it's sent in
  that turn, word for word, also when the turn is about something else.

### 4. Shopping facts are never needs (D)

`read.ts` NEED_RULES: how often something is bought, what is running low, which app it's ordered on, and order history are
never needs. Order history goes only through `import_order_history` (item tables). Verify (§6) removes such a need if one gets
saved.

### 5. One need per thing, merged; a clash is asked (F)

`read.ts`, needs:
- **This week or from now on.** A wish about a planned meal ("phulka with paneer butter masala on Friday", "no matar masala
  roll") is a touch. It's also a need only when the words say it's how they always want it ("Fridays are always…", "from now
  on…"). When it's unclear which, it's a touch only.
- **Change, don't add.** When the lines are about something an existing need already covers (same people, meal and days), the
  read upserts **that need's id**, with its text rewritten to hold both the old and new parts that still stand. It never adds a
  second need beside it.
- **A clash is asked, not merged.** When the new words contradict an existing need and the read can't tell which one the
  family wants now, it writes one `question` naming both ("Saturday dinner is saved as phulka with matar masala. Should
  Saturday dinner be something different instead, from now on?") and saves neither part of the clash.

### 6. Verify corrects, never deletes the family's words (G)

`VERIFY_SYSTEM`: may correct how something was saved (scope, person, meals, split, merge duplicates), and may remove a need
only when it duplicates another or is a shopping fact (§4). It never removes what the family said and never drops a routine
word or need that came from their lines.

### 7. Ask once (G)

- `reply.ts`: the reply also gets **the questions already asked** (read questions and earlier reply questions, from
  `setup.questions`) and what the family answered to them. It never asks again about something asked before, answered, or
  accepted for now (§1).
- `cycle.ts`: the reply's `question` is stored in `setup.questions` like the read's, so the next reply sees it. Storage only.
- The clash question in §5 replaces the reply's "still not working" question when the cause is two needs pulling against
  each other.

### 8. Staples repeat by design (E)

Score and decide prompts (`score.ts`, `decide.ts`): dishes and accompaniments named in a meal's usual words (phulka, roti,
rice) are expected to repeat on that meal and are never a variety failure. The `findings.ts` repeat facts stay as they are,
as neutral observations.

### 9. The plan in any chat is the app's (H)

`skills/planner`: "what's the meal plan", "what's for dinner" and any question about the plan, in any chat (the DM or the
Family group), go to `tell`; its `message` is sent word for word. The Butler never reads the planner's data with `api` and never
writes a plan in its own words. (`plan_question` already answers from the stored plan through `render.ts`.)

### 10. The app says why to share (I)

`flock.app.json`: `family.shareReason: "so you both can plan the weekly meals together"`. The setup status gains
`usable: true` once the first plan is accepted (`settledAt` set). Flock offers to share at that moment (owner, 2 Dec: once the
app is usable, not when setup is fully done), so the offer comes before the grocery-app steps. From then on the status also
returns `share_with`: the people in the household tree the owner would plan with (spouse first), with name and relation,
read from the tree as stored (no model call). Flock asks the question and does the invite (Flock spec, F1). The planner never
asks it itself.

### 11. Small

- The Evening reminder ran right after Zepto connected (13:50) and posted "Logged your Zepto orders: chips (80 g) now come about
  once a week". A connect or import never triggers the reminder's run. The builder confirms what started that run.
- Duplicate needs in the run ("two rotis at dinner", "oats on Sunday", "South Indian lunch" each twice): covered by §5 and §6.

## Not in scope

- Filtering imported orders (owner: import everything).
- A Saturday check-in (the daily checks cover it).
- Any code check on meal meaning. `server/legacy/` stays disabled.

## Tests

- **New fixture `core/fixtures/museGlow-2dec`**: the real lines of the run (Butler DM 13:05–14:21 and the Family group
  14:12–14:21), in the `realRun8.test.ts` style on the fake model, asserting what the code does with model answers:
  - `plan_ok` lines set `settledAt`, and the rest of the week is planned in that same tell;
  - a `plan_range` plans the asked range;
  - a `said`-only change runs no plan, score or revise;
  - a shown meal untouched by the message and not broken by a need this message changed is not rewritten;
  - the reply's question lands in `setup.questions`.
- **Read replay** (`scripts/replay-read.ts`) on a real model with the run's lines, checked:
  - the three approvals read as `plan_ok`;
  - "till next Saturday" gives the right `plan_range`;
  - school, class and WhatsApp lines give no changes;
  - the Zepto summary gives no need;
  - Friday and Saturday end as one need each, or as one clash question, never four;
  - "We will decide it on Saturday" saves nothing and sets `plan_ok`.
- **Verify replay:** for the "decide on Saturday" line, verify removes nothing.
- **`replay-v5.ts` end to end** on the run's lines (real model):
  - no repeated question;
  - Thursday dinner keeps phulka;
  - no plan change in the turns from 13:53 to 14:21 except the ones the family asked for;
  - every plan change comes with a message.

## Calls made while writing this (check these)

- **"Shown" means saved.** Every meal saved from today on counts as shown. No delivery state is stored: §3's Butler rule makes
  every `message` go out. The narrowing in §3 is about needs only. Plate and cook-time failures already change only meals that
  were asked for (v5 loop).
- **`plan_range` fills gaps only.** It plans the days in the range that have no plan; meals already planned (and approved)
  stay. When one turn has a touch change, the rest of the setup week and an asked range, they go out as **one** message: the
  whole plan from today, with one set of words. `plan_range` on its own isn't approval; approval is `plan_ok`.
- **`share_with`:** the adults in the household tree, spouse first, each `{ name, relation }`, leaving out anyone the planner is
  told is already in the Flock family. The offer comes when the app is `usable` (the first plan accepted),
  through Flock's existing after-setup question, now asked at usable (owner, 2 Dec). The field's shape is the contract with the Flock spec (F1), built together.
- **No migration.** As in v5-core: fixes apply from now on. Muse-glow is re-tested from a fresh setup, not on its current
  household.
- **The Evening reminder (§11):** the builder finds what started the 13:50 run and fixes it where it lives. When that's
  Flock's routine scheduler, the fix goes with the Flock spec.
- **The fixture** is built from the run's chat lines only (copied from the staging instance's data). Phone numbers and emails
  are replaced, and no `app.db` or log is committed.

## Left to the builder

- The exact wording inside the prompts.
- Where `share_with` is computed from the tree.
- The fixture's exact assertions.
- How the reply input lists earlier questions.
