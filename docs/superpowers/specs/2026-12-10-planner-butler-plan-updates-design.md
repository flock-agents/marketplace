# Planner: the Butler drives plan updates (5.4.0-exp.2)

Decided by the owner on 10 Dec. Replaces the 2026-12-09 message-bursts design (a 20 s timer and Flock's chat.say), which is
dropped: no timer, no app-posted update line, no Flock version dependency.

## The two calls

1. **`tell`** saves feedback, as before: read, keep (this_time / rule / option), verify, save. It no longer re-plans for a
   saved change. Code records on the household row what the plan now OWES (`core/owed.ts`, `householdStore.owed()`):
   - a this_time change (a touch of a planned meal that is not an option) owes that meal, with what they asked there;
   - a rule (a need, a slot's fill or planned state, the routine, a dish's contents) owes the upcoming planned meals it is
     about (`loop.ts changeScope`) and the changed need ids;
   - an option, or a fact about no planned meal, owes nothing.
   tell always answers `plan_update` (owner, 10 Dec, round 2): `null` when no plan update is needed, else update_plan's input,
   `{ meals: [{ date, meal }], about }`: every meal owed at that moment (the this_time meals and the rule-scoped planned
   meals), and plain words for them ("this Saturday's lunch only", "upcoming lunches", "the meals this rule is about"). Its
   message is the "Saved…" words only; an owed this_time change says "Saved for this <weekday> only." (it is saved, not changed
   yet); "Changed this <weekday> only." stays for a meal changed inside tell (the setup's restart path).
   Still planned inside tell: the setup's own plans (the open first plan, the OK, the rest of the setup week), and a plan
   question or a plan range they asked, which first re-plan whatever is owed, then answer from the plan.
2. **`update_plan`** (`{ meals? }`, tell's `plan_update.meals`) re-plans exactly what is owed: given meals, only the owed entries
   about them and only those meals, with those entries' changed needs, clearing only those entries (a given meal not owed is
   ignored and logged); none given, everything owed. It re-plans through `planAndReply`: the this_time meals with their asks (the
   specific path; the range is scored on the changed needs too), or, with only rules owed, the generic re-check of the meals
   they are about. Answers `{ ok: true, message, changed }` ("Updated the plan: …", or "The plan already fits that."), sent word
   for word; `{ ok: true, message: "", nothing_owed: true }` when nothing is owed; `{ ok: false, say }` on failure, owed kept.

Each tell adds an owed entry with a sequence number; update_plan clears only the entries it re-planned (by sequence number), so a rule
saved while it ran, or an entry it was not given, stays owed. update_plan is not in turn with tell (it would hold up the family's next message); a second
update_plan waits for the first.

## Fallback

If the Butler never calls update_plan, the owed set is re-planned before the next plan is shown or made: the `plan` op, and
tell's plan question / plan range path.

## The Butler

tell answers `plan_update`: null, or the meals to update. When it is not null, call `update_plan` next with those meals, as
soon as tell finishes (no line of the Butler's own in between), and send its message word for word. When it is null, never call it.
