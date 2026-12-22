# Meal Planner: the simple chat path

Status: approved by the owner on 21 Dec 2026. The "Owner decisions" section at the end wins over anything above it
(get_plan ships now; routines are plain wishes; the planner changes only the named meals).
Flowchart: https://claude.ai/artifact/Sts6pBdWYBDhaJTY5Gr8Hb

## Why

Every fix round added another rule to the chat path, and the rules started fighting each other. A model read every
chat line and guessed "one time or lasting"; one wrong guess ("paneer bhurji for Ekta at dinner" saved as every
dinner) then fought every later ask. Code decided which meals were in scope, ran two revise rounds and chose between
them, and a hard rule failed a meal by itself. Planning a meal should be simple: take the request in the family's
words, plan it, score it once, fix it once, send it.

## The design

Both Butler tools keep their names (`planner_tell`, `update_plan`). Only the logic behind them changes.

**planner_tell = save a preference.**
- The Butler calls it only for lasting things: the family's words say always, every day, daily, never or from now on.
- It passes plain fields: who, which meal(s), what food, and a kind: soft wish | always | never | target (nutrient,
  number, at least / at most).
- Code stores it as given. No model reads the chat lines anymore.
- Its answer lists the planned meals a newly saved hard rule breaks, as information. The Butler decides whether to call
  `update_plan` for them; code changes no meal itself.

**update_plan = plan meals.** The Butler passes the family's request in their own words plus the dated meals it names.
1. The planner (model) makes the change.
2. Code computes the nutrition numbers and checks the hard rules. Both go to the scorer as notes: a hard rule never
   fails a meal by itself; it is guidance to the scorer.
3. The scorer judges once: is it okay? What the family asks now beats a saved soft wish.
4. If not okay, one revise, and the result goes out. No second scoring, no choosing between rounds.
5. Anything the planner could not do (its left_out) goes to the Butler as the planner wrote it, with code's numbers.
   The Butler phrases it.

**Setup** (the first interview) is untouched: it keeps its current read.
**Later, separately:** read-only `get_plan` and `get_numbers` tools.

## Kept and removed

| Kept | Why |
|---|---|
| The two tools and their names | The Butler and its skill keep working |
| Scoring once | Catches a plan the family would object to |
| One revise | The scorer's reasons are worth one fix |
| Stored hard rules + code's hard-rule check (as notes) | Code is exact; the scorer weighs it |
| Nutrition numbers in code | Numbers must be the same every time |
| Setup's read | Setup works; this is chat after setup |

| Removed | Why |
|---|---|
| The read on chat lines after setup (one-time vs lasting guessing, wishes saved by mistake) | Its wrong guesses lasted and fought later asks |
| The in-scope meal code | It missed asked meals and judged plates nobody asked about |
| Revise round 2 | Re-argued the same trade-off, slower reply |
| The tie / keep rule between rounds | With one revise there is nothing to choose |
| The plan_update signal | A hand-off with no words; the Butler calls update_plan directly |
| Hard-rule auto-fails | A hard rule is guidance to the scorer |
| Code quietly adding meals | Changed meals nobody named |
| Left_out regrouped into choices by code | Showed one rotation as three pick-ones with wrong totals |

## What each file roughly loses or gains (from a skim, not a build plan)

- `apps/planner/flock.app.json`: `tell` gets plain preference fields (who, meals, food, kind, target, and maybe remove);
  `lines` stay for setup only. `update_plan` input becomes the request in words plus `meals: [{date, meal}]`; `needs`,
  `likes`, `kept`, `targets` go. Both descriptions are rewritten short.
- `server/core/routes.ts`: `/api/tell` after setup saves fields and returns hard-rule breaks; the `plan_update` answer
  and the WRITE_CHANGE / UPDATE_PLAN_NEXT* instructions go. `/api/update-plan` takes the new input.
- `server/core/cycle.ts`: the after-setup message path loses the read call, `owing`, owed touches/facts, `replanFor`,
  forced likes/targets, the restated check, breaking meals added to the update, `saveAsked`, `kept`/`kept_say`.
  `updateFor` loses the added hard-rule-breaking meals, `keptOf`, waiting likes / `next_plan`, unmet notes. Gains a
  small save-preference function (store, check hard rules against the plan ahead, list breaks).
- `server/core/loop.ts`: loses the scope set (`mustPlan`, `changeable`, `scopeOf`, the ask-adds-scope step), the round
  loop (`MAX_REVISE_ROUNDS`/`EVAL_MAX_ROUNDS` become one revise), `keepCandidate`, `fixedItems`, dropped-round text and
  carried verdicts. Keeps numbers, code's notes, locked meals, family dish names, portions on their measures.
- `server/core/decide.ts`: rubric loses "a broken hard rule is always fail with quality 0" (hard-rule notes become
  guidance) and gains "the request now beats a saved soft wish"; carried `known` verdicts go. Meal items = meals the
  request named plus meals the plan changed (code's before/after).
- `server/core/inTheWay.ts` / `gapFacts` in cycle.ts: keep the day totals per left_out entry; stop regrouping entries
  into choices.
- `server/core/read.ts`, `keep.ts`: used by setup only after this; the touch/keep (this time / from now) parts used
  after setup can go.
- `skills/planner/instructions.md`: tell only for lasting words, everything else to update_plan in the family's words;
  no plan_update step.
- Tests: those for owed changes, plan_update, scope, round 2 and the keep rule go; new ones for save-as-given, hard-rule
  breaks listed, one score, one revise.

## Open questions (with recommended answers)

1. One-time occasions the read used to save ("Dad is away Friday", "office dinner Friday"): now just an update_plan
   request in words? **Recommend yes.**
2. Lasting routine facts (who eats where, a meal off on a weekday): does planner_tell need a kind for these?
   **Recommend a "routine" kind with plain fields.**
3. Removing or changing a saved preference ("Ekta doesn't need paneer anymore"): planner_tell with a remove?
   **Recommend yes, naming the preference as planner_tell's answer (later get_plan) shows it.**
4. Plan questions and dish feedback ("what's for dinner Tuesday?", "the bhindi was too oily") go through the read today
   and lose their home when it goes. **Recommend shipping the read-only get_plan with this change; feedback goes to
   planner_tell only when lasting, to update_plan only when it asks for a change.**
5. Which meals may the planner change beyond the dated ones named ("something lighter this week" names none)?
   **Recommend any unlocked meal ahead; code's before/after list shows the scorer every change, and the scorer says not
   okay when the change is bigger than the words.**

## Owner decisions on the open questions (21 Dec)
1. One-time occasions: just an update_plan request in words.
2. Lasting routines (who eats where, a meal skipped on a weekday): NO new kind. They are saved like any wish and go into the planner's prompt as text; the planner decides the plates.
3. planner_tell has a remove: drops a saved preference; the read's removal logic is deleted.
4. Ship the read-only get_plan with this change (plan questions; numbers).
5. The planner changes only the meals the request names.
6. The Butler clarifies a vague request before calling update_plan (unclear who, which meal, or whether it is lasting). A clear meal with no dish named is not vague: the planner picks.

## After live 28: five fixes (owner, 21 Dec; 5.8.0-beta.5)
1. **Find dishes (step 8b).** The scorer may say what dishes a failing plan is missing, only when it failed because the
   options ran out (a target short with the family's dishes, the same dishes again, a rule leaving too few); a failed
   portion, a missed ask or a broken rule says nothing there. Then, once and before the one revise, one model call names
   about 8 to 12 real dishes from its own knowledge (no web search for ideas) that fit the family's cuisine, diet and rules.
   Code reads their numbers through the numbers read (catalog first), leaves out any a hard rule code checks keeps off now
   (by name or contents), and keeps the rest in the dish book as suggestions (never deleted). The revise gets them with the
   numbers of one serving; they count as new dishes, except what the family asked for. The revise stays unscored (option A).
   update_plan's facts list the found dishes the plan did not use (`found`); the Butler offers them once, and a yes goes to
   `planner_tell { keep_dishes }`, which makes them the family's own.
2. **A shortfall over every planned day ahead.** `still_short` counts each target over every planned day from today, never
   only the days a change touched: it names every short day, and the said-once signature compares like with like, so a
   change that does not move it says nothing new.
3. **Scorer:** a meal the family asked to change gets a different dish; a portion changed alone does not make that change.
4. **Scorer:** a side put on every plate for the request is cooked once for all: no fault and not others' food changed
   unasked; any other change to their plates still is.
5. **A recipe searched for a dish the model does not know.** The numbers read answers per dish whether it knows how the
   dish is made. For one it does not know, with no words from the family about it and a search on this Flock: one web
   search with only the dish's name, then the same read again for it with what was found. A dish once read is kept, so it is
   never searched again.
