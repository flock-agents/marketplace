# Meal Planner 5: the small core

Owner decision (1 Dec): the planning core is rebuilt small. The 4.6 core had about 120 code places judging meaning, in
separate modules that fought each other; every eval failure traced to one of them while the model was often right. In 5.0 the
model judges, code stores, scopes, matches dish names to the catalog, renders and passes neutral observations.

Fresh start: no migration of 4.x household data. A household on 5.0 with no household model yet redoes the short setup chat.
The catalog (kinds.json and the household layer) is kept.

## Data

One row in `planner_household` (JSON columns, `version` for the document's shape):

1. **Family tree** (`tree`): household, groups ("Parents", "the kids") and people only when the family needs one apart.
   Each node: `needs` (diet, health, likes, dislikes, portion, age, words) and `presence` (usually home or a visitor, stays
   with explicit from/to dates, away dates, fasts on dates or weekdays). Every fact keeps `said: { quote, by, on }`.
2. **Routine** (`routine`): the meals of the day with what they generally eat there (their words), who eats where per
   weekday (home / packed / out), cook visits (weekdays, time, meals, minutes, words), meals eaten out or ordered in.
3. **Requirements** (`requirements`): every rule or preference stated: text, quote, who (node ids), meals, weekdays,
   from/to, hard or soft, do or dont. The one place feedback writes rules to.
4. **Weights** (`weights`): plates, effort, variety, requirements. Adjusted only by the model (read step).
5. **Setup** (`setup`): setup question ids answered or skipped, open questions for the family, chat ids read, the first
   plan's range and when it was shown, when feedback came, when setup was done.

Plan storage reuses `slot_days` (one meal on one date: `slot` is the meal's name, `skip` for eaten out / ordered in) and
`slot_dishes` (the meal's dishes), with two added columns on `slot_days`: `plates` (JSON `[{ who, dishes, packed?, note? }]`)
and `cook`. A lunch box is a plate with `packed: true`, on the days it exists. `dish_ingredients` are filled from the
catalog's ingredient names when a plan is saved (no amounts). The Week page, the reminder and the pantry read these as before.

## The cycle

One cycle for setup, feedback, rule changes and weekly plans; there is no other write path for meaning.

1. **Read** (`core/read.ts`, 1 call, balanced): the family's lines + the household model + today + a 21-day calendar with
   weekday names + the planned meals near today + open setup questions. Returns changes to tree / routine / requirements /
   weights, the setup question ids answered, `touches` (meals it touches, with what the family wants there), a `question`
   when unsure (never a guess), and `saved` lines for the Butler. Dates come back as explicit ISO dates; code saves them as
   they are.
2. **Plan** (`core/plan.ts`, 1 call, balanced): the meals to plan (a range, or the touched meals with the rest of the range
   as fixed context), the household model, the catalog (dish names by kind, with contains tags), recent history and the dish
   book. Returns meals: status, dishes, per-person plates, packed plates. Code matches each dish name to the catalog
   (normalised name or aka); a real dish the catalog lacks is added to the household layer.
3. **Score** (`core/score.ts`, 1 call, balanced): all four criteria for the planned meals in one call: each plate (complete,
   goes together, meets that person's needs), each cooking session's effort against the cook's time, variety across the
   range with required repeats, each requirement met. Code passes neutral observations (a dish name that is a dish type in the
   catalog, a dish on a plate that is not in its meal), marked as automatic and possibly wrong. The same call writes the short
   message for the family and, only when something fails that the family must settle, one plain question.
4. **Revise** (`core/loop.ts`): the failing meals go back to Plan with the scorer's own reasons, at most 2 rounds. A round is
   kept only when its weighted total (model scores x household weights) is higher. Plates whose meal did not change keep
   their score (cache by meal content).
5. **Reply** (`core/render.ts`): code renders the saved meals as a plain list; the message and the question are the
   scorer's. No scores, ids, reasons or rule text are rendered.

### Calls per operation

| op | calls (typical / most) |
|---|---|
| update during setup | 1 / 1 (read); 0 when no new line |
| update after setup touching meals | 3 / 7 (read, plan, score, then up to 2 x plan + score) |
| feedback | 3 / 7 |
| plan (first 3 days) | 2 / 6 |
| make_plan (a week) | 2 / 6 |
| status, set_answered | 0 |

### Prompts

- `read`: what to change, how to scope it, explicit dates, ask when unsure. Model-tier purpose `read`.
- `plan`: whole range or touched meals; a meal is one set of dishes; plates from it; real dishes only. Purpose `plan`.
- `score`: the four criteria, the message and the question. Purpose `score`.
- Revise reuses `plan` with the scorer's reasons (purpose `revise`).

Tiers (`core/tiers.ts`): read, plan, revise, score: balanced. Unknown purpose: balanced, logged, never fails.

## Module map

```
server/core/
  types.ts           the household model and the plan, as types
  calendar.ts        today, a 21-day calendar with weekday names, a range of dates (no meaning)
  catalog.ts         dish names: match (normalised / aka), dish-type names, ingredients, the household layer, the prompt list
  householdStore.ts  load / save the household model and its setup state
  edits.ts           apply the read's changes to the model (pure)
  planStore.ts       the plan in slot_days / slot_dishes / dish_ingredients; the week view; history
  ask.ts             one JSON model call with its tier
  tiers.ts           purpose -> tier
  read.ts            step 1
  plan.ts            step 2 (and revise)
  score.ts           step 3
  loop.ts            plan -> score -> revise
  render.ts          the plain list and the message envelope
  cycle.ts           the operations: message (update / feedback), plan a range
  setup.ts           status: the setup questions as the Butler asks them
  sendTo.ts          who gets the plan message
  routes.ts          the HTTP routes behind the ops
```

## The Butler and UI contract kept

- Ops: `status`, `set_answered`, `update`, `plan`, `feedback`, `make_plan`, `apply_setup` keep their names, inputs and answer
  shapes (`{ saved, gaps, confirm, changed, meals, message?, send_to, not_read_yet?, say? }`, `{ done, focus, act_now? }`).
- The setup questions in flock.app.json and their rounds are unchanged; the meals question stays "What do you generally eat
  for breakfast, lunch and dinner? Recall what you had in the last few days."
- Removed ops (their meaning now goes through `update` / `feedback`): set_person, set_cook, set_slot, set_slot_day, add_dish,
  set_rule, record_made. Kept: shopping, cart, items, recipes, dish videos and ratings, reminders, set_shopping_apps,
  set_setting, record_feedback.
- `GET /api/weeks/:monday` keeps the WeekView / MealView / DishView shape (plate lines in `notes`). `POST /api/slot-days`
  keeps the Week page's own edits (dishes typed by the family, ordered in): stored as the family's, never re-planned.
- `GET /api/family` keeps its shape, built from the tree, routine and requirements.

## Old modules: disabled, kept as reference

The old modules are moved to `server/legacy/` (excluded from tsconfig, the build and the default test run; their tests are
kept beside them). Nothing in the live server imports them. `server/legacy/README.md` lists each module, what it tried to
handle and the eval lesson. The real cases they handled are carried into the prompts and into tests as model context, not as
code checks; the table below says which came from where.

| learning | from | now |
|---|---|---|
| A child's box: one simple dish, school days only, follows lunch when they say so | read.ts, plates.ts, makePlan.ts | plan prompt, test |
| An adult carrying the home lunch stays at lunch, no separate box | makePlan.ts | plan prompt |
| A diabetic elder's "two phulkas, no rice at night": a plate note on those meals only | notes.ts, mealNotes.ts | plan prompt (plate notes) |
| A fast until evening: off breakfast and lunch, light own plate at dinner | read.ts, exceptions.ts | plan prompt |
| A fast with no day is asked, never applied every day | read.ts | read prompt (ask when unsure) |
| Fast foods: sabudana, fruit; no grains; accompaniments alone are no plate | planChecks.ts | score prompt |
| Visiting vegetarian parents: no meat anywhere they eat; their rule holds only while they stay | planChecks.ts, factChecks.ts | plan + score prompts, test |
| A rule said about one group is that group's, not the house's | factChecks.ts (failure) | read prompt |
| "Next Friday" is the model's ISO date, never code's | dates.ts (failure) | read prompt, test |
| No main food twice a day (potato three times) | mainFoods.ts | score prompt (variety) |
| One sabzi is a plate cap, not a cook cap | rules.ts, makePlan.ts | read prompt (requirement scope) |
| Sambar and rasam are mains; curd, chutney, papad are sides | rules.ts | plan prompt |
| A category word ("dry sabji", "dal") is never a dish | migrateMeaning.ts, dishType.ts | plan prompt + catalog observation |
| A swapped-out dish does not come back that week | changes.ts | score prompt (variety) |
| No dish two days running or at lunch and dinner the same day | fillWeek.ts | score prompt |
| Effort is the cook's real work: shared dough or pot counts once | blocks.ts, window.ts | score prompt (sessions) |
| The cook's time is per visit, from the family's words | visitTime.ts | score prompt |
| An allergy: garnish is a note, a main ingredient is out | planChecks.ts, allergy.ts | plan + score prompts |
| Eggs a few times a week, paneer 2 to 3, dal every couple of days | factors.ts, mainFoods.ts | score prompt (variety) |
| The plan is a suggestion; the family's edits are kept | docs, changes.ts | planStore (edited meals fixed) |
| Never internal reasons in replies | planLoop.ts (failure) | render.ts, score prompt, test |
| A low score is improved in small steps, then one question | planLoop.ts | loop.ts |
