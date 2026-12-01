# Legacy: the 4.6 planning core (disabled)

Meal Planner 5.0 replaced these modules with the small model-first core in `server/core/` (docs/v5-core.md). They are kept
here only as a reference for what they tried to handle. They are **disabled**:

- nothing in the live server imports them (the build bundles `server/index.ts` and what it reaches);
- `tsconfig.json` excludes `server/legacy`, and they no longer compile against the live schema (their imports point at
  modules that moved here or tables that are gone);
- `bunfig.toml` keeps `server/legacy/**` out of the default `bun test` run. Their tests are kept beside them, unrun.
- The 4.6 offline evals (`evals/`, `tests/evals/`) score the slot model (slots, templates, library) through these modules and
  are disabled the same way; only `evals/lib/model.ts` (the OpenRouter plumbing) is still used, by `scripts/replay-v5.ts`.

The real cases they handled were carried into the new core as prompt guidance and tests (docs/v5-core.md, "Learnings"), never
as code checks. The eval lesson of 1 Dec: about 120 code places judged meaning here, and every failure traced to one of them
while the model was often right.

| module | what it tried to handle | lesson |
|---|---|---|
| fillWeek.ts | A full code planner: rotating the family's dishes per plate part, pinned days, shares, protein days, goal sides, a visit's dish cap | Filled "Roti + Dal + Sabzi" at lunch after the family said dal at lunch is too much; added "chicken curry on the side" for vegetarian parents. Rules now go to the model as context. |
| kinds.ts (templates, plates) | Meals as category templates ([Roti, Sabzi]); bare words; regional words | Curd rice is rice and curd; sambar and rasam are mains; a category word is never a dish. Kept as prompt guidance; the catalog is only ideas now. |
| dishType.ts | Category words ("Sabzi", "Usual sabji", "Dal") never a dish | The plan prompt and the scorer judge "a specific dish someone can cook"; no word list. |
| factChecks.ts | Double-checking big facts (a stay, a hard rule, a new person) | "Unsure" demoted the family's correction to a note; the read is now saved as given, and asks one question when unsure. |
| planChecks.ts, allergy.ts, rules.ts, targets.ts, ruleScope.ts, ruleImpact.ts | Code rule enforcement on plates (veg, no eggs, avoid, swap, require, cap, fasts) | A person's rule became house-wide; omelette marked "not for" everyone; empty plates. Hard rules are model context and scored by the model. |
| exceptions.ts, habits.ts | Away days, eating out, guests, rushed days; one person's occasional dish | An exception holds only at its own meal, day and people. Now presence dates and requirements with scope, in the family's words. |
| score/factors.ts, gates.ts, profile.ts, profileStore.ts, window.ts, views.ts, sections.ts, mealScore.ts, ... | Code formulas for ease, repeats, goals, cooking time; gates that blocked | "Friday lunch needs 2h10" from formulas. The batched scoring prompts were lifted into core/score.ts; the formulas and gates are gone. |
| blocks.ts, visitTime.ts | Effort per dish and per visit | Effort is the cook's real work, shared dough or pot once: now the scorer's judgement against the cook's time in their words. |
| dates.ts (startDate, saidDates; in legacy/datesMeaning.ts) | Working out "next Friday" in code | Resolved "next Friday" as this Friday. The read model writes ISO dates from a 21-day calendar. |
| read.ts, readPrompt.ts, setup.ts, update.ts, updateState.ts, tidyHome.ts, migrateMeaning.ts, profiles.ts, roles.ts | Reading the family's words into slots, plates, profiles with enums, rules with kinds; shaping own meals and boxes in code | "A child's lunch box was the family's lunch as made + curd rice"; a Saturday box without school. The people-as-groups, quotes and scope guidance was lifted into core/read.ts. |
| plates.ts, notes.ts, mealNotes.ts, messages (plan texts) | Per-person plates, notes, the plan message | Raw rule wording pasted into plate text; "<child>: cooked for separately" from a profile flag. Plates are now the model's, rendered plainly. |
| planLoop.ts, requirements.ts, judge/*.ts | The converging loop, the checklist, findings | The fallback question pasted raw score reasons into the chat. The loop (keep a round only if better) lives on in core/loop.ts; the reply has its own call that never sees internal text. |
| makePlan.ts, planDays.ts, planRange.ts, planEdits.ts, changes.ts, route/*.ts, jointCall.ts, setupStatus.ts, setupRanges.ts, recipients.ts, feedback.ts, migrations.ts, householdCatalog.ts, mainFoods.ts, gate (2.0 profile) | Week planning in steps, edits, routes, the setup status, recipients | One cycle in core/cycle.ts; status in core/setup.ts; who gets the message in core/sendTo.ts. |
