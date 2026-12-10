# Planner: rule shapes and slot lists

Date: 2026-12-09. Status: design, awaiting owner approval. Repo: marketplace `apps/planner` (planner 5.x core,
`server/core/`). Branch: a new branch off `fix/planner-restart-and-box` once that one is tested and merged.

## 1. Why

Every replay of real family chats finds new failures, and each fix so far has been a guard for one case. The root cause is
that a firm rule lives only as text: the planner model is told it, the scorer model judges it, and nothing in code can
tell whether a plate keeps it. So "two plain parathas" arrives as one paratha, a box misses its fruit, and the planner's own
check logs FAIL and keeps the plan anyway (replay of 9 Dec, three families).

Planner 4.x had rules in code and dropped them for three reasons (`apps/planner/docs/v5-core.md:3`,
`docs/2026-11-26-one-meaning-model-design.md` R2/R3, CHANGELOG 5.0.0-exp.6):
1. Meaning was judged in about 120 code places in modules that fought each other.
2. Rules were ingredient tags; a rule naming a dish became a made-up tag no dish carried.
3. Every hard rule failed closed and "nobody without food" filled the hole silently (Idli every breakfast); "mostly"
   became "always".

This design brings back code checks for a few firm rules only, built so none of the three can recur.

**Evidence.** Sorting every standing statement in the three families' chats (private replay data, kept outside the repo):

| kind | count | examples (anonymised) |
|---|---|---|
| fits one of the shapes below | 15 | grandpa: no egg, no mushroom; eggs 4 / 2 / 1 per adult and child; the child's lunch is two plain parathas; one breakfast item a day; when it is upma, pancake for the child; lunch is one sabji and roti |
| soft, stays text | 10 | "you can suggest dal once a week", "sometimes chole bhature", "healthy", "surprise me", "good protein" |
| neither | 1 | daily protein / fibre / calorie targets (needs nutrition data) |
| how meals are laid out | 8 | a snack box separate from breakfast; a bus snack slot; the child's breakfast is the family's; "school food is not from what we make" |
| one-offs | 6 | "keep it light today", "swap Monday and Wednesday" |

The second most repeated complaint was layout: what goes in a box or a slot ("mixture is the bus snack, not breakfast",
"fruit only at breakfast", "send idli or dosa when we make it, otherwise pancakes").

## 2. Goals, non-goals, anti-goals

**Goals**
- A firm rule the family states is checked in code on every plate of the plan that creates the meal; the model fixes
  what fails. A "never" break left after the revise rounds is taken off the plate; any other is said in the message, never
  sent silently.
- A slot (a box, a bus snack) keeps its own dishes, can share the family's meal on stated dishes, and is checked
  in code.
- Every structured rule and slot list is said back from what was stored, so a wrong read shows the day it is saved.
- The three families' 15 rules are the regression set.

**Non-goals**
- Nutrition targets (grams, calories); frequency over a week ("dal once a week"); taste words. They stay text for the
  planner and scorer, as today.
- People identity (one child saved as three people): separate fix, Flock family roster.
- Chat issues (questions asked many times, direct questions unanswered, spouse grocery ask): separate fix.

**Anti-goals (a failure even if it works)**
- A soft wish ("mostly", "sometimes", "can suggest") becoming a rule on every meal.
- A rule target that matches no dish ("salad" as a tag), or an unknown dish treated as breaking a rule.
- Code inventing food to fill a hole a rule left.
- A second place that reads the family's words: shapes are written once, by the read.

## 3. Approaches considered

- **Chosen: an optional `shape` on the existing need, plus a `fill` on the existing slot.** The read already writes needs
  and slots; it adds the structured part when the words are firm and the targets resolve. A need without a shape stays
  exactly what it is today. No migration; no new table; the scorer keeps judging everything else.
- *Rejected: a separate rules list beside needs.* Two records of one fact, the R1 failure of the one-meaning design.
- *Rejected: let the scorer model judge harder (stronger prompts, more rounds).* That is today's approach; the replay shows
  it fails on counts and boxes, and fails differently each run.
- *Rejected: code fixes plates ("settle": fill boxes, set counts, add named dishes).* Certain, but rigid: it would override
  the family's one-off asks and repeats 4.x's code-decides-food failure. The replay's parathas failure was the check, not the
  model: the scorer passed "Plain paratha" once and failed it later, when the meal could no longer be revised. A code check in
  the plan that creates the meal fixes that.
- *Rejected: "only in these meals" as a rule shape.* Every case in the chats is about which slot a dish belongs to; slot
  lists (5.2) express it as layout, with nothing to judge.

## 4. Constraints

- 5.x split holds: the model judges meaning once (the read), code stores, scopes, matches dish names, checks and renders.
- Targets resolve only to a catalog dish or kind (`kinds.json`, `core/catalog.ts`) or a food group (`core/contents.ts`
  `FOOD_GROUPS`). A family dish outside the catalog is kept in their words and asked about once (unknown = plan and ask).
- Repo is public: fixtures from real chats are anonymised (names, health, travel) before commit.
- Tests: one file at a time; never the full suite or a whole-project `tsc` (laptop crash).

## 5. Design

### 5.1 Rule shapes (on `Need`)

`Need` gains `shape?: Shape`. Who, meals, days, hard/soft and the family's words stay on the need as today.

| shape | means | example |
|---|---|---|
| `exclude { foods }` | none of these on their plate | grandpa: egg, mushroom |
| `include { foods, count? }` | one of these on their plate, at least `count` of it | 4 boiled eggs; 2 plain parathas; lunch has roti |
| `max_dishes { count }` | at most `count` dishes on the meal (staples not counted) | one breakfast item a day |
| `when { has, then?, not? }` | when the meal has one of `has`: their plate gets `then` (an `include`) and/or loses `not` (an `exclude`) | upma → pancake, no upma for the child; Egg satti soru → no egg curry for grandpa |

`foods`, `has` and fill lists are lists of targets: `{ dish, count? }` (a dish by name: a catalog dish **or a dish the
family named in their own words**, such as pancake, almonds, peanut butter sandwich; matched by name words, as dish names
are matched today), `{ kind }` (a catalog kind or sub-kind: "dosa" covers masala and set dosa), `{ group }` (a food group,
for `exclude` by ingredient). A dish target is never turned into an ingredient tag: "avoid salad" excludes dishes named
salad, nothing else. Only a `group` is checked through dish contents.

Shapes are written only on needs saved as hard. A soft need never gets a shape (lead's call: firm words are what make a
need hard, so the two go together; a soft shape would be a rule nobody enforces).

**When the read writes a shape** (rules in `read.ts` next to `NEED_RULES`):
- Firm words only: "doesn't eat", "no", "only", "just", "is the rule", a number. "Mostly", "sometimes", "can suggest",
  "try to", "once a week" never get a shape.
- A `kind` or `group` target must be one the catalog or `FOOD_GROUPS` knows; a word that is neither is a dish target.
- Existing pairings (`when` on a need) are conditional removals; they map to `when { has, not }`. They are read into shapes
  on the next read that touches them; untouched ones keep working through today's `pairingParts` checks.

**Code validates** each shape on save (`edits.ts`): an unknown kind or group, count < 1, `when` with neither `then` nor `not` → the shape is
dropped, the need kept as text, and the drop logged. The model never sees a half-valid shape.

**Said back** from the stored shape, not the model's words: "Saved: Grandpa, never egg or mushroom." / "Saved: the child's
lunch, 2 plain parathas." / "Saved: when breakfast is upma, pancake for the child."

**The read's second pass** (`verifyStep`, `VERIFY_SYSTEM`) gets the same shape and fill rules as the read, so a
correction never rewrites a firm rule without its shape. Its box rule changes (owner, 9 Dec): a box that is only the meal
packed ("his lunch goes in a tiffin") stays a packed plate of that meal; a box with anything of its own (its own dishes,
an "always" item, an "otherwise") is a slot with a `fill`, whose `from` may share the meal ("one side of the breakfast,
plus fruit, 5 almonds, 1 walnut").

### 5.2 Slot lists (on `RoutineMeal`)

`RoutineMeal` gains:
- `fill?: { from?: { meal: string; when?: Target[] }; own?: Target[]; always?: Target[] }`
  - `from`: the slot shares that meal's dish; with `when`, only when the meal has one of those.
  - `own`: the slot's own dishes, rotated, used when `from` does not apply.
  - `always`: added every time (fruit).
- `planned?: false`: the family said this food is not made at home ("not from what we make"). The slot is kept so it is
  never asked again, and is never planned.

| family's words | saved |
|---|---|
| "one side of the breakfast made in the morning, fruit, five almonds, one walnut" | `from: Breakfast`, `always: fruit, 5 almonds, 1 walnut` |
| "when we make idli or dosa we send that, otherwise pancakes" | `from: Breakfast when idli, dosa`, `own: pancake` |
| "pancake, paneer pakoda, moong cheela, uttapam, with fresh fruit" | `own: those four`, `always: fruit` |
| "mixture, makhana, peanut butter sandwich, dates are the bus snack" | `own: those four` |
| "school food is not from what we make" | `planned: false` |

A dish named in another slot's `own` list is never planned on the shared plates of this slot's meal (mixture stays out
of breakfast). The ban is by the named dish only, not its kind (`own: uttapam` does not keep dosa out of breakfast), and
never applies to a dish one person's shape puts on their own plate (pancake for the child at breakfast under the upma
rule). That is the whole of "only in certain meals". (Lead's calls.)

Said back: "Saved: the child's tiffin, the breakfast when it's idli or dosa, otherwise pancake, always fruit."

### 5.2b Recap before the first plan (owner, 9 Dec)

During the setup questions nothing is said back after each answer (the interview keeps moving). With the first plan, one
short recap comes before the plan, built in code from what was stored:
- the meal slots: which meals, for whom, on which days; boxes and snacks with their lists; what is eaten out or not
  planned ("Breakfast, Lunch, Dinner every day; the child's Tiffin Mon to Fri; Sunday dinner eaten out; school lunch not
  planned");
- the firm rules (shapes), grouped by person.
Soft preferences are not listed. About ten lines at most. It ends with "Tell me if anything's wrong." and nothing else (no
pointer to the rules list; they ask for it when they want it). After setup, saved lines are said per message as today;
more than three in one message are grouped by person under one "Saved:".

### 5.3 Check in code, fix by the model (owner, 9 Dec)

Code never changes a plate. It checks; the model fixes. (Owner: fixing in code would make plans rigid again, and would
override what the family asked for one meal.)

New `core/check.ts` (it absorbs today's `hardNeedBreakList`), run after the plan call and after each revise call, before
scoring (`loop.ts planLoop`). Pure, no model calls. It returns one **problem** per plate that breaks a hard shape or a slot
list, worded exactly for the revise call: "Tue 15 Dec Lunch, the child: the rule says 2 plain parathas; the plate has 1
plain paratha." / "Mon 14 Dec Tiffin: should be the breakfast's dish (idli or dosa) or pancake, plus fruit; it has Poha."

What it checks:
- `exclude`: a matching dish on their plate (food groups through dish contents).
- `include`: no matching dish on their plate, or the count below `count` (read from the dish name's leading number, the
  existing convention: "Four boiled eggs").
- `max_dishes`: more non-staple dishes on the meal than the cap.
- `when`: the meal has `has`, and their plate lacks `then` or still has `not`.
- slot `fill`: the slot's dishes are neither the `from` dish (matched by `when`) nor an `own` dish, or an `always` item is
  missing; a dish named in another slot's `own` list on this meal's shared plates.
- Not flagged: a plate the family asked for this time in this message (their one-off ask wins for that plate), and locked
  meals.

**Which meals can be revised: unchanged.** The existing filter (`revisable`) stays exactly as it is: a meal is revised when
this message asked about it, when it breaks a need saved or changed in this message, or when code finds a break on it. A
change to one lunch never re-plans other lunches. Because code now checks shapes in the plan that creates a meal, a wrong
plate is caught then, not by a later scoring. A new standing rule still reaches the meals already planned that break it, as
today (a need saved in this message).

**How the model is told:** each problem is a `why` line on its meal's revise target (`plan.ts Target.why`), next to the
scorer's reasons. The plan and revise prompts also carry each slot's list and each shape in the stored words
("the child, Lunch: 2 plain parathas"), so the first plan can get it right.

**After the last round** (`MAX_REVISE_ROUNDS`): an `exclude` break is taken off that plate, as `stripHardBreaks` does today
(safety). Any other problem left is sent as the model left it, with one plain line in the message ("Tuesday lunch has one
paratha for the child, not two."). Code adds nothing.

**The scorer** is told which needs code checks ("(checked by code)") and does not judge them again; it keeps judging
everything else.

**One meal for all (`routine.oneMeal`)**: a shape that names one person still holds for that person (the family's specific
word wins over the general preference); the model is told so in the revise line.

### 5.4 Fixes from the replay that belong here

- **Slot days**: a custom slot (bus snack) planned only on its first day in the 9 Dec replay. Diagnose in `slots.ts slotDays`
  / the plan call and fix, with a test.
- **"Not from what we make"**: the read writes `planned: false` instead of a slot plus a hard need.

## 6. Tests and evals

No new eval framework: the 5.x evals (`docs/v5-core.md`, Tests) carry it.

**Two sets.**
- **Build set: the three prod families** (`evals/families/`). Their 15 firm rules and 8 layout statements are what the work
  is built and tuned against; every one must pass, and their 10 soft lines must get no shape.
- **Check set: the three earlier households** (`core/fixtures/`: manish, owner, museglow). Not looked at while building.
  Run after: their firm rules get the right shape or fill, nothing that passed before fails. A change that passes the build
  set and fails the check set was fitted to three chats and is reworked, not shipped.

**Where each part is measured.**
- Extraction (shapes, fills, `planned: false`, no shape on soft words): `scripts/replay-read.ts`, extended to the three
  prod families and to report each saved shape and fill against the family's line.
- Checks on plates: `scripts/replay-v5.ts`, its report gains one line per plate breaking a hard shape; the bar is
  zero. The prod families' plan cases in `evals/live-families.ts` (`op: "plan"`) assert the same.
- Unit, fake model: `check.test.ts` (each shape, each slot-list row above, one-off asks and locked meals not flagged), `edits.test.ts` (validation drops a bad
  shape), `read.test.ts` (firm vs soft words); each replay failure found while building is pinned as a test in the style of
  `liveRun1208.test.ts`.
- The planner-direct replay of the three prod chats (`evals/replay3-direct.local.ts`, private, local) before the owner tests.

Fixtures from the prod chats are anonymised before commit (repo is public).

## 7. What this replaces from `fix/planner-restart-and-box`

That branch ships first, as it is, after the owner's local test; no further fixes go on it. Its three open replay failures
(two parathas, the snack box's items, a failed check kept) are fixed here.

| on that branch | here |
|---|---|
| restart, numbered rules list, spouse grocery ask, shopping apps, box `for` names | untouched |
| snack box as its own slot | kept; `fill` added on the slot |
| dish contents (`contents.ts`) | kept; checks `group` targets |
| own easy dish default, one meal for all (`routine.oneMeal`) | kept; the revise line uses it for `when` and `include` |
| plate guard (`keepUnasked`) | kept; it is about asked meals, not rules |
| `stripHardBreaks` | kept as the last step for `exclude`, reading the shape |
| `hardNeedBreakList` | absorbed into `check.ts` |
| `forbiddenBy` (code reading "no X" from need text) | replaced by `exclude`; kept only as the fallback for needs saved before shapes |
| pairing code (`pairingParts`, `plainDislike`) | replaced by `when` for new rules; old pairings work until touched |

## 8. Left to the builder

- Field names inside `Shape` and `fill`, and how a `Target` is stored, as long as they resolve as in 5.1.
- How rotation for `own` reads history (reuse the variety findings where they fit).
- How problems are worded, within the examples' shape.
- Exact said-back wording, within the examples' shape.
