# Meal Planner 5: the small core

Owner decision (1 Dec): the planning core is rebuilt small. The 4.6 core had about 120 code places judging meaning, in
separate modules that fought each other; every eval failure traced to one of them while the model was often right. In 5.0 the
model judges, code stores, scopes, matches dish names to the catalog, renders and passes neutral observations.

Fresh start: no migration of 4.x household data. A household on 5.0 with no household model yet redoes the short setup chat.
The catalog (kinds.json and the household layer) is kept.

Owner priorities (1 Dec, later the same day): quality and flexibility first, the number of calls is not a concern; the data
is mostly the family's own words; the catalog is optional; every dish in a plan is a specific dish, never a category.

## Data

One row in `planner_household` (JSON columns, `version` 2 for the document's shape). Only the structure the cycle needs is
structured; everything about food is the family's own words, on the node it belongs to.

1. **Family tree** (`tree`): the household, groups ("Parents") and people only when someone needs something of their own.
   Each node has `needs` (everything about food that shapes plans: text a cook would read, the quote and who said it, a light
   scope written by the model: meals, days in words, from/to dates, hard or soft, and `everyone` for a need a group puts on the
   whole table while it is there: "while my parents are here, no egg dishes for anyone"), `about` (other facts, not food: age,
   school, daycare), `presence` (usually home or a visitor; stays and away with dates) and `said`. There is no separate rules
   list: the scorer's checklist is every need across the tree, each with its stable id.
2. **Routine** (`routine`): the family's **slots** (the meals of their day in their own names and order, each with its weekdays
   or only some dates, except dates, `off` days eaten out / ordered in / leftovers / skipped, a time and their usual words; an
   `off` day is a slot-day even on a weekday the slot is not on, so the cook's Mon to Sat dinner "ordered in on Sundays" has
   its Sunday dinner, saved ordered in);
   who eats where (node, slot, weekdays, home / packed / out); the cooks' visits (with `paid`, time, meals, how much time); and
   other words. The model writes weekday lists and ISO dates; code only looks them up.
   Every list in the household changes item by item: the read returns { upsert, remove } per list (an item with a saved id or
   the same key changes only the fields given; anything not mentioned stays; removal only by the family's words). About lines,
   stays and away are added to, never replaced.
3. **Weights** (`weights`): plates, effort, variety, needs. Adjusted only by the model.
4. **Setup** (`setup`): question ids answered or skipped, open questions, chat ids read and recent chat, questions handed out,
   the first plan's range, when feedback came, when setup was done.

The catalog (kinds.json) is only a list of dish ideas in the plan prompt; the pantry and the daily messages read a known dish's
ingredient names and night-before prep from it.

**Plans** reuse `slot_days` (one slot on one date; `skip` for eaten out / ordered in / leftovers / no meal) and `slot_dishes` (the
meal's dishes), with `plates` (one plate per person eating it: the dishes of that meal they eat, `packed` for a box, a short
kitchen note), `cook`, and `scores` (the last score of each plate: internal, never shown). **Who eats a meal** comes from the
routine's where, each node's stays and away, and whether it is usually home (`core/presence.ts`). The model's plates are kept as given: someone with no plate (or an empty one: a fast through that
meal) has none, and only a meal with no plates at all is everyone's. Plates stay internal: the
message and the Week page show the meal's dishes, then what is made especially for someone ("Missi roti for Evani"), and a
kitchen note only on a plate that differs from the meal's shared dishes (a standing need is never a note).

## The cycle

One cycle for setup, feedback, rule changes and weekly plans; there is no other write path for meaning.

**Since 5.7 (the slim cycle, owner 20 Dec)**: read (the needs, and whether to re-plan, with the change in the family's words)
-> plan (sees the whole unlocked plan ahead with the change, returns only the meals it changes) -> code's numbers and findings
on each plate -> the scorer decides -> up to 2 revise rounds on the failing meals -> for a target still short, one call for
what is in the way, each change with the total it reaches. No reply call: code answers. Before the first plan the answer is
the plan's own `message`, sent word for word; after it, `facts` (`changed`, `meals`, `rules`, `notes`, `failed`, `sources`,
`week_link`, with tracking on `nutrition` day totals and `still_short` with `in_the_way`) and `facts_say`, which the Butler
answers in its own words (`kept` + `kept_say` for what a message kept; the grocery question alone in `message`). Steps 4 and
5 below are the 5.6 cycle, kept for history.

1. **Read** (`core/read.ts`, 1 call): the family's new lines (the Butler's own lines marked as the assistant's) + the recent
   chat + the household model + today + a 21-day calendar with weekday names + the planned meals ahead + the open setup
   questions. Returns changes to the tree (nodes and their needs) / routine (slots, where, cooks) / weights, the setup question
   ids answered (also when their facts are already saved), `partly` (an open setup question answered in part: only its missing
   piece, worded to recall what they said; the setup status asks that in place of the question, once: the next reply that answers it
   closes it (`answers_ask`: a bare "no" counts, a line wholly about something else does not, `cycle.ts answersAsk`), but only
   once its ask was really sent, an assistant line since the hand-out carrying most of its words, `closeHandedOut`;
   a quick plan sent in its place takes the hand-out back), `touches` (planned meals it
   changes, with what the family wants there; owner, 8 Dec: a meal named with no day, "curd rice for Aarav for dinner", is the
   next one of that meal still ahead, today's when it has not been eaten yet by the time now the read is given, else
   tomorrow's, one touch, and a touch's want never adds anything for someone the lines did not name; when the touches are still
   the same meal on several days and the family's lines name no day or span, code keeps only the first, `oneMealTouches`), `plan_question` (their question about the planned meals, answered from the plan,
   never asked back) with `plan_meals` (the planned meals it is about, `{ date, meal }`; empty for the whole plan or week), a `question` when unsure (never a guess) and `saved` lines for the Butler. Dates come back as explicit ISO dates; code saves everything as given (no demotion, no date maths).
   `plan_ok` is true when the lines accept the planned meals as they are, also with a question or ask not about the meals
   ("this looks good, what next?"), and for "go with this for now" / "we'll decide on Saturday" (accepted for now, nothing else
   saved); it sets `setup.settledAt`. `plan_range { from, to } | null` is a range they ask to have planned ("the whole week",
   "till next Saturday"): after the message, those days are planned where nothing is planned yet (`planRange`, fill only), and
   it is one message with the turn's other steps (the whole plan from today). The setup's first plan is 3 days (owner, 10 Dec,
   `FIRST_PLAN_DAYS` = 3 from its first day, and any later day the plan call asks for). Its message is the plan only (no saved
   lines before it: the plan is what the family checks), closed by one short line (`keep.ts FIRST_PLAN_CLOSE`: does it look
   right, the rest of the week follows); the reply's words are left out. The rest of the setup week (`SETUP_WEEK_DAYS` = 7 from
   the first plan's first day) is planned by the tell that answers it: an OK (`plan_ok`), a meal they touched or a meal the turn
   changed, in the same call and one message (`cycle.ts restOfSetupWeek`, `setup.ts restOfWeek`: the days from today with no
   saved slot-day and some slot of the family's on them, fill only); a household that answered it with days still open is
   retried on a later turn that changes nothing and asks nothing about the plan. Since 5.6.1 the rolling top-up plans those
   days before any answer (owner, 15 Dec); their first OK then plans nothing again and shows them as saved, with the Week page
   line, and a change still shows the first plan again until the OK (`setup.ts firstPlanOpen`). After the first plan the status
   asks nothing as setup (`after_plan`; owner, 17 Dec: the 3-day plan is the setup-complete step), apart from the grocery
   question (`setup.ts groceryStep`: with the reply to their OK or a change; with no reply, once on the next 9 am message:
   `setup.ts groceryMorningDue`), and is `done` as soon as the first plan went (owner, 18 Dec; `setup.ts afterFirstPlan`). Where it starts (owner, 8 Dec,
   `setup.ts firstPlanStart`, local time): made before 16:00 (`FIRST_PLAN_CUTOFF_HOUR`) it starts with today's dinner, today's
   meals before dinner never planned (`slots.ts dinnerOrLater`: Dinner and any meal read after it; a dinner eaten out or
   ordered in that day is saved as that); from 16:00 on it starts tomorrow. Later plans and quick plans are unchanged. A meal
   nobody cooks is saved with its `skip`, never left out. The interview always completes (owner, 7 Dec): a plan asked for
   before the setup questions are done (`planner_plan`, or a `plan_range` through tell) is a quick answer, never
   `setup.firstPlan`, whose message ends with `SETUP_OFFER` ("I have a few more questions ... Shall I continue with them?");
   `setup.offer` holds it until the next family reply, which goes on (the read's `setup_continue` true, or a setup question
   answered) or pauses the questions (`setup.paused`: no question asked until they say go on or the next plan offers again).
   Once every question is asked, the first plan is `FIRST_PLAN_DAYS`, also when fewer days are asked for. Lines not about food (school, classes, sign-ins, sharing, order
   history) return no changes and no touches. **What counts as a change** (`edits.ts changesAnything`, plumbing): a node upsert
   that brings only `said` quotes or `about` facts (not food) and leaves kind, name, parent, presence and needs as saved is
   stored but plans nothing (no verify, plan, score or reply); nor does a need sent back as it is saved.
   **Skips and whys**: a meal question they skip ("decide later", "leave breakfast") is never asked again and that meal is not
   planned (`MEAL_QUESTIONS`, `rangeRun`) until the read lists it as answered (they ask for it); what an earlier plan holds
   for it from today on is taken off the plan (`planStore.removeMeals`; past days and the family's own edits stay), so no
   reply after the skip shows it. `plan_why` (they ask why
   something is in the plan) is answered from `sourcesText` (each rule with who said it) and the plan is not sent again.
   **Whose words** (`edits.ts attributeQuotes`, plumbing by text): a quote found in a line takes that line's speaker as `by`
   (null for "Family"); a quote found only in the assistant's lines is dropped, and so is a node's quote from a line of at
   most two words (a greeting). The read's prompt says the same: `by` is the line's speaker, greetings are never quotes.
   **Whose node** (`edits.ts nameSpeakers`, plumbing before the read): Flock may add a line's `relation` (the speaker's
   relation to the owner, "spouse"); the read sees it as "Navi (spouse): …". A speaker the tree does not know by name takes the
   one person node still named only by a word of that relation ("husband" for spouse, same sex where the word says it): its
   name becomes theirs, its id stays. Two such nodes, or none: nothing changes.
2. **Plan** (`core/plan.ts`, 1 call): the meals to plan (a range, or the touched meals, each with what it is now, and the rest of
   the range as fixed context by its dishes only), the household without the family's quotes, recent history by its dishes, what
   the family said about dishes, and the catalog's dish ideas. Returns each
   meal: status, dishes, per-person plates (a person's own dish inside the meal; a packed plate for a box), the cook, and the
   dishes new to the family. Code keeps every asked meal as given, except that a touched meal whose
   want names someone keeps every other person's plate as it was (`loop.ts keepUnasked`, owner, 8 Dec: "curd rice for Aarav"
   also put a soup on Navi's plate); a plate of a group the named person is in, or of a member of a named group, is theirs.
   **Asks stay on the meal** (owner, 8 Dec): what the family asked for a meal is saved on it (`slot_days.asked`, a list in
   their words, oldest first, the newest `MAX_ASKS` = 4, no repeats, `planStore.ts`); every later plan of that meal is given
   all of them in order, the later holding where two clash (`loop.ts asksText`), and is checked for them. A meal left as it was
   is not judged again. The family's own edit of the meal on the Week page clears its asks.
3. **Score** (`core/score.ts`, 1 call, its own): the whole range on four criteria: each person's plate at each meal against
   their own needs and their groups' (complete, goes together, keeps their needs, every dish a specific dish someone can cook;
   never a meal or a dish scored alone), each cooking session's effort
   against the cook's time (judged by what dishes share: a variation from the same dough or batter adds little), variety across the range with the repeats asked for, and every requirement met or not with the
   meals that break it. Each touched meal with asks also gets its own yes/no check that it gives what was asked
   (`decide.ts`, owner, 8 Dec: "something with paneer" came back as moong dal khichdi): a miss fails the meal and drives the
   revise round. Plates of a meal that did not change keep their score. Code's findings (`core/findings.ts`: an asked meal
   with no plan, a dish on nobody's plate, and every dish or catalog main ingredient that comes more than once across the plan and
   the recent meals, with its meals, twice in a day or on back-to-back days) are neutral facts, marked as automatic
   observations that are not rules and may be wrong; the planner gets the variety findings too. The scorer is told which meals
   may change, and names only those for variety and effort.
4. **Revise** (`core/loop.ts`, `core/plan.ts` REVISE_SYSTEM): small and focused (a revise that carried the whole household,
   every meal's plates and the dish ideas thought through its whole reply budget on DeepSeek and answered nothing). It gets only
   the meals to fix, each with what it is now, who eats it, the ids of the needs that hold there and the scorer's reasons; each
   of those needs once; the routine of those meals (the family's usual words, the cooks and their time); the findings that name
   them; and the other meals and history by their dishes only. It returns only the replacement meals. A failing meal goes back
   with the scorer's own reasons when it may change: it was asked
   (the range of a new plan, the meals the family's words name), or a need the scorer says is not met names it and that need is
   one this message saved or changed (`changedNeeds`: the needs the read removed, and every need new or different in content
   from before, its `said` aside, after the read and the check; null for a new range, where every unmet need counts). A need
   that was already unmet never rewrites a shown meal on a later, unrelated message. A repeat or an
   effort finding on any other meal never rewrites it. When variety fails and the scorer names no meal at all, code names
   the meals this run was asked to plan that bring a dish or a catalog main ingredient back (`findings.ts` repeatedMeals, most repeated first; the
   first time a dish comes stays), never counting a dish in that meal's usual words, a dish a range need names, or a catalog
   staple (roti, rice, curd); each goes to revise with the count as its reason. At most 4 rounds; a round is kept only when its weighted total (the
   model's scores x the household's weights) is higher. A round that is no better is dropped and the next one tries the failing
   meals not tried yet, also those the dropped round's scoring found on meals it did not change; the loop stops when nothing is
   left to try. The family's own edits and past days are never changed.
5. **Reply** (`core/reply.ts` 1 call, `core/render.ts`): after a change, the message shows only the changed meals (owner, 8
   Dec, `cycle.ts changeShown`), with the meals a question beside it names; the whole plan from today (every planned day, in day
   and slot order) only when the change touched more than half of the planned meals ahead (`WHOLE_PLAN_SHARE` = 0.5) or they asked
   to see the plan (a `plan_question` naming no meal). A question about the plan shows only the meals its `plan_meals` name
   ("what's for dinner tonight?": tonight's dinner, `askedMeals`), the whole plan only when it names none (owner, 7 Dec); a new
   range shows that range. One call writes the short words from what the read understood, the meals actually changed and saved,
   and only the meals shown (owner, 8 Dec: "whats dinner tomorrow" showed Wednesday's dinner and the words named Tuesday's);
   when those are only some of the planned meals, code checks the words (`strayDishes`: a dish of a planned meal not shown, named
   as whole words after the shown dishes' own names are taken out), asks once more with the dishes it named, and then uses words
   built from the shown meals ("Here is Wednesday dinner.", `shownWords`). "Why is this in the plan?" still sees the whole plan. The
   Week page link goes only with the whole plan (owner, 8 Dec, `cycle.ts wholePlanShown`): the first plan, a new weekly plan, a
   turn joined into the whole plan, or a change or question that shows every planned meal ahead. A one-meal answer, a change
   showing only the changed meals, and a quick plan during the setup questions go without it (`render.ts messageText` takes the
   link as optional). The days read as the chat lists them (owner, 10 Dec, `render.ts daysText` with the slots, `planDaysText`
   for a stored plan): each day the family's meals in reading order (Breakfast, Lunch, Dinner), then each box on its own line; a
   dish made for someone that their box that day holds goes only on the box's line, never also "for them" on the family meal's;
   people by their names, the owner too (`ownerName`: their node's own name, else the speaker Flock relays as the owner, else
   the one speaker with no relation, else the one person the saved quotes are by; never "self" or "Me"). What a rule's shape
   or a slot's list still finds wrong after the last revise round (`loop.ts unfixed`) goes to the log only, never the chat; a
   dish taken off a plate for a hard "no X" (`struck`) is still said. And, when something still fails after the loop, one short can-do question asking which way they prefer (owner, 1 Dec: the
   plan goes out with its best version and that question, never "it didn't fit"; the answer goes through tell and becomes a
   need). Only a model call that truly failed says "Your plan is on its way." It never claims a change that
   was not saved, answers a question about the plan from the plan, never sees scores as numbers and is told never to mention
   checks, rules, ids or reasons. It also gets `questionsAsked`: the questions already sent (the read's and its own, kept in
   `setup.questions` only once sent, at most 20), each with whether it is closed and the family's line that followed, and never
   asks again about something asked, answered or accepted for now. Its `question` is stored like the read's. A message that changed nothing, asked nothing about the plan and where nothing fails makes no
   reply call; a question about the plan alone is read and answered (2 calls).

After feedback the whole plan is checked again: an untouched meal changes only when the scorer says it now breaks a need.

### Calls per operation

| op | calls (nothing fails / each revise round adds 2) |
|---|---|
| update during setup | 1 (read); 0 for no new family line |
| update / feedback touching meals | 4 (read, plan, score, reply) |
| update / feedback with a rule and no meal touched | 2 (read, score) when nothing fails |
| a question about the plan | 2 (read, reply); 3 when the words named a meal not shown and were asked again |
| plan (the first 3 days), make_plan (a week) | 3 (plan, score, reply) |
| status, set_answered | 0 |

At most 4 revise rounds: 11 calls for a plan that keeps improving, 12 for feedback.

### Prompts

Purposes and tiers (`core/tiers.ts`): read, plan, revise, score, reply, all balanced for now, and reasons (the decision scorer's
text call) on fast; an unknown purpose is balanced and logged. The read's guidance (people as groups, relation words as names, renames, a visitor's diet stays theirs, a rule's
scope, fasts, boxes on school days, categories stay pattern words) and the batched scoring prompts were lifted from 4.6.

### Scoring on the decision model (selectable)

`core/decide.ts` scores the same four criteria on Flock's decision model (`platform.model.decide`, System One: levels and
probabilities, no text). Every question is narrowed to what it judges:

- meal questions (state: a short judging guide only): a `score` question for each present person's plate at each meal to score
  (0 "breaks a need of theirs" to 4 "fits them well"), carrying only that plate, what the family generally eats at that meal and
  the plate needs that hold for that person there (their own and their groups', scoped by meal and dates in `presence.ts`); a
  `noul` question per plate need at each meal it holds at, with the plates of the people it holds for; a `score` question per
  cooking session against the cook's time;
- range questions (state: the window, the last 7 days of history and the planned days as weekday, date, meal and dishes, and the
  findings as automatic observations, not rules): one `score` question for variety and a `noul` per range need.

Each need carries a `scope` the read sets: `plate` (judged on one person's plate at a meal) or `range` (how often, repeats,
variety). Plate questions never judge range needs. A plate need is met when every meal it holds at keeps it. Each group goes in
the fewest calls of 20 (the decision model's cap), all in parallel. What passes is the household's own `bars` (types.ts: plate,
effort and variety levels 2 of 0 to 4, a need at a yes-probability of 0.5 by default); the read moves a bar a step stricter or
looser when the family's words show it, keeping their words in `bars.why`. Only when something is below its bar, one small text
call (purpose reasons, fast) writes a short why and the meals to change for those items; the output is the LLM scorer's shape,
so loop and reply are unchanged.

The read writes each need as what the family means, with common sense (`read.ts NEED_RULES`): for whom, only the meals and
situations it is about, a dish preference only when that dish is in the meal (its words say so and `when` lists the dish words;
code asks a need with `when` only where one of them is on the plate), mixed needs split into their parts, usual patterns saved
as needs, one need and one cook visit once. After a read that saved anything, one check (purpose verify, balanced) sees the lines,
what was saved and the household, and its corrections are applied once through the same edit path; a check that does not answer
leaves the lines unread. Every decision state carries the family's usual food (the slots' usual words and the range needs): a plate
is asked whether it is the kind of food this family eats, and variety is judged against what they expect to repeat. The reply sees
the family's earlier lines and saved needs and asks at most one question, only for a real open choice they have not settled.

The scorer is `SCORER` in `core/tiers.ts`, or `PLANNER_SCORER=decide|llm` on the host. A run uses the one it is set to: with no
decision model the scorer fails plainly (`unavailable`), never switching to the LLM scorer.

## Module map

```
server/core/
  types.ts           the household model and the plan, as types
  calendar.ts        today, a 21-day calendar with weekday names, a range of dates (no meaning)
  findings.ts        neutral facts about a plan for the prompts: repeats of dishes and main ingredients
  catalog.ts         the catalog as ideas for the prompt; a known dish's ingredient names and night-before prep (pantry, reminder)
  householdStore.ts  load / save the household model and its setup state
  edits.ts           apply the read's changes to the model (pure)
  planStore.ts       the plan in slot_days / slot_dishes / dish_ingredients; the week view; history
  ask.ts             one JSON model call with its tier
  tiers.ts           purpose -> tier; which scorer
  read.ts            step 1
  plan.ts            step 2 (and revise)
  score.ts           step 3 (the LLM scorer)
  decide.ts          step 3 on the decision model (selectable), reasons only for what failed
  loop.ts            plan -> score -> revise, kept only when better
  reply.ts           step 5's words
  render.ts          the plain list and the message envelope
  context.ts         how the household and meals are shown to the model
  cycle.ts           the operations: message (update / feedback), plan a range
  setup.ts           status: the setup questions as the Butler asks them (before the first plan: the meals question,
                     "anything special?", the planner's own follow-ups, prep, a child's name; each asked at most twice)
  sendTo.ts          who gets the plan message
  routes.ts          the HTTP routes behind the ops
  app.ts             puts it together (database, model, clock and household facts handed in)
```

## The Butler and UI contract

The planner has its own agent (the cycle); the Butler only relays. Three meal tools:
- `status`: where the setup is and what to ask next (`{ done, focus, act_now?, usable, share_with? }`, for the Butler only).
  `usable` is true once the first plan is accepted (`settledAt`); from then `share_with` lists the adults in the tree the owner
  would plan with, spouse first, each `{ name, relation }` (read from the tree as stored: person nodes whose id is an adult
  relation word, never the person asking, a cook or someone not usually home; no model call). Flock offers to share at
  `usable`, worded with `family.shareReason` from `flock.app.json`; the planner never asks it itself. Once a paid cook's visits
  are saved with no time of day or no time to cook, it asks for them once, recalling her days and meals (`cookTime`). A child
  known only by a description (a person node named "my toddler", "the kid") has their name asked once, merged into the next
  round's question or the confirms (`childName`); the read renames that node on the answer, its id kept.
- `tell { lines: [{ id?, text, who? }], butler? }`: every food or plan message from the family, word for word, several lines
  in one call: setup answers, needs, visits, swaps, how a dish went, the reminder's questions, new dishes a week, "skip that".
  Lines already read (by id or words) change nothing; one change at a time per household (an in-process lock). Answers
  `{ applied, saved, confirm, changed, message?, post_message?, send_to?, done, focus, act_now?, not_read_yet?, say? }`.
  A `message` comes with `post_message: true`: Flock posts it in the chat itself as its own message and tells the Butler it
  went (`message_sent`), so the focus's next question is a message of its own after it (owner, 7 Dec). The planner's own
  grocery question goes the same way when it is due (only after the first plan since 5.6.1-beta.6: with the reply to their
  OK); nothing goes as `then_send` any more.
  **After the first plan** (5.6.1-beta.8, owner 19 Dec: "everything is dynamic") a `message` is only that grocery question,
  alone and exact (`instructions`: `SEND_ASK`). Everything else is `facts` { changed?, meals?, rules?, notes?, failed?,
  sources?, week_link? } (meals as `{ date, day, meal, dishes }`) with `facts_say`, the one instruction: the Butler answers
  in its own words, short, the Week page link when the whole plan or the rest of the week is the subject. An OK to the first
  plan answers the note "The rest of the week is planned: <day> to <day>." and the `week_link`, no day list. With a plan
  update owed, `next` says to call update_plan in the same turn and answer from its facts.
- `update_plan { meals? }`: re-plans the meals tell's `plan_update` named. Before the first plan `{ ok, message, changed }`;
  after it `{ ok, changed, facts: { changed?, meals?, notes?, week_link? }, facts_say, send_to, kept?, kept_say? }`, or
  `{ ok: false, facts: { failed }, facts_say }`; no reply-writer call.
- `plan { from?, days?, week_start? }`: the setup's first plan with no input, some days, or a week. After the first plan
  (not a quick plan) it answers `{ ok, from, to, facts: { meals, week_link }, facts_say, send_to, confirm }` (days already
  planned: those days' facts, `already_planned: true`).

Recipes: `save_recipe`, `set_dish_video`. Shopping operations are unchanged. The app's skill (`skills/planner`) says how to use
them; the setup skill (`skills/planner-setup`) the setup. The Week page reads `GET /api/weeks/:monday` (WeekView / MealView /
DishView, a dish's `for_people` from the same view the message uses) and writes its own edits with `POST /api/slot-days`.
`GET /api/family` answers only names, slot names, the house row and the shopping apps (no Family page).

## Old modules: disabled, kept as reference

The old modules are moved to `server/legacy/` (excluded from tsconfig, the build and the default test run; their tests are
kept beside them). Nothing in the live server imports them. `server/legacy/README.md` lists each module, what it tried to
handle and the eval lesson. The real cases they handled are carried into the prompts and into tests as model context, not as
code checks; the table below says which came from where.

| learning | from | now |
|---|---|---|
| A child's box: one simple dish, school days only, follows lunch when they say so | read.ts, plates.ts, makePlan.ts | plan prompt, test |
| An adult carrying the home lunch stays at lunch, no separate box | makePlan.ts | plan prompt |
| A diabetic elder's "two phulkas, no rice at night": kept by his plate's dishes; a note only where his plate differs | notes.ts, mealNotes.ts | plan prompt, render |
| A fast until evening: off breakfast and lunch, light own plate at dinner | read.ts, exceptions.ts | plan prompt |
| A fast with no day is asked, never applied every day | read.ts | read prompt (ask when unsure) |
| Fast foods: sabudana, fruit; no grains; accompaniments alone are no plate | planChecks.ts | score prompt |
| Visiting vegetarian parents: no meat anywhere they eat; their rule holds only while they stay | planChecks.ts, factChecks.ts | plan + score prompts, test |
| A rule said about one group is that group's, not the house's | factChecks.ts (failure) | read prompt |
| "Next Friday" is the model's ISO date, never code's | dates.ts (failure) | read prompt, test |
| No main food twice a day (potato three times) | mainFoods.ts | score prompt (variety) |
| One sabzi is a plate cap, not a cook cap | rules.ts, makePlan.ts | read prompt (requirement scope) |
| Sambar and rasam are mains; curd, chutney, papad are sides | rules.ts | plan prompt |
| A category ("Dal": which dal?, "Sabzi", "Usual sabji") is never a dish | migrateMeaning.ts, dishType.ts | plan prompt, scorer, read prompt, tests, replay report |
| A swapped-out dish does not come back that week | changes.ts | score prompt (variety) |
| No dish two days running or at lunch and dinner the same day | fillWeek.ts | findings (facts), score prompt (judgement) |
| Effort is the cook's real work: shared dough or pot counts once | blocks.ts, window.ts | score prompt (sessions) |
| The cook's time is per visit, from the family's words | visitTime.ts | score prompt |
| An allergy: garnish is a note, a main ingredient is out | planChecks.ts, allergy.ts | plan + score prompts |
| Eggs a few times a week, paneer 2 to 3, dal every couple of days | factors.ts, mainFoods.ts | score prompt (variety) |
| The plan is a suggestion; the family's edits are kept | docs, changes.ts | loop (edited meals locked) |
| Never internal reasons in replies | planLoop.ts (failure) | render.ts, score prompt, test |
| A low score is improved in small steps, then one question | planLoop.ts | loop.ts |

## Tests

- `core/profile.test.ts` (M1): the real setup chats through update; the profile saved as the read gave it; dates as the model
  wrote them; scope kept; one call.
- `core/firstPlan.test.ts` (M2): plan, score, revise, reply; "Dal" and a leaky box revised away; a worse round not kept; no
  internal words in the message.
- `core/feedback.test.ts` (M3): feedback writes the rule, re-plans the touched meal, fixes an untouched meal that now breaks it;
  the parents' meat plate replaced; edits locked; a failed read loses nothing.
- `core/edits.test.ts`: applying the read's changes.
- `scripts/replay-read.ts`: the extraction replay: both families' real setup and feedback lines through the read step only, the
  saved household checked against every fact they said (also `--check-db` on an eval home).
- `scripts/replay-v5.ts`: the real conversations (core/fixtures) on a real model, with a report (calls, categories saved as
  dishes, internal words in messages, the household and the plan). `scripts/replay-v5.test.ts` runs it on a fake model.
- `core/plates.test.ts`: one plate per person; a weekday lunch for two adults with missi roti fails both and is revised; a
  child's missi roti beside the adults' phulka passes; no household plate stands in for people; scores kept per meal.
- `core/slots.test.ts`: a day's meals on the Week page in the family's slot order (`meals.ts weekView`, `slots.ts inSlotOrder`), not
  the order they were saved in; lunch and dinner only, a Sunday brunch, a one-date festival dinner, Saturday dinner ordered in, the
  cook's Mon to Sat dinner ordered in on Sunday; a day nobody cooks (a set day, the planner's own order_in, or no slot that
  day) counts as planned, so the setup week ends and the Week page shows the meal ordered in.
- `core/render.test.ts`: the family reads dishes and what is made for someone, never plates; a note only on a plate that differs.
- `core/realRun8.test.ts`: the Manish family's v5-8 run: the revise prompt small and focused (and plan and score without the
  quotes or every meal's plates), a set-day dish as a need with its days in every prompt, a person's usual dish beside the
  family's, no standing need as a note, a fast's empty plate kept, the cook's times asked once in recall form.
- `core/realRun8.test.ts`: the owner's v5-8 run: the whole plan after a change with "where did Friday go?", standing needs never notes, a question about the
  plan answered from it, repeats as findings, a two-meal fix that stays two meals, a setup question answered in part.
- `core/liveRun1208.test.ts`: the 8 Dec live test: "curd rice for Aarav for dinner" changes tonight's dinner only and only
  Aarav's plate, shown alone; most of the plan changed or "send the week" shows it all; "whats dinner tomorrow" words that name
  Tuesday's dishes are asked again, then built in code; the first plan from today's dinner before 16:00, tomorrow from 16:00;
  the Week page link only with the whole plan ("what's for dinner tonight?" and a one-meal change go without it).
- `core/askKept.test.ts`, `core/loop.test.ts`, `core/decide.test.ts`: an ask is checked (a miss fails the meal), kept on the
  meal for later plans, asks add up with the later holding, and a Week-page edit clears them.
- Every score call is logged in the planner log (per meal and person, effort, variety, each need).
