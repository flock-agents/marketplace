# Planner: fixes from two live families (family-a + family-b, 7–8 Dec)

Date: 2026-12-08 · Branch `fix/planner-restart-and-box` off marketplace `stage` @19008af5 (= planner 5.3.1, released to v2 by
PR #113) · Target: planner 5.3.2 · Status: awaiting approval

## Why

Two prod families used the Meal Planner hard on 7–8 Dec and corrected it again and again. The owner wants their real messages
to become the tests that fix the planner properly, not a patch per message.

- **family-a** (Jaya, Navi, son Chirag, a cook), planner 5.2.2.
- **family-b-8170** (Lata, Manish, son Yash, Manish's father "Appa", a cook), planner 5.2.2.

Evidence was gathered read-only on prod. Part 4 and part 6 were then replayed offline on **5.3.1**, on a copy of
family-b's planner data, with prod's models (flock-fast = gemini-3.1-flash-lite, flock-balanced = gemini-3.5-flash-lite).
5.3.1 does not fix them.

## Goals

Six parts. Each starts from what the family said, and each example becomes a test.

| # | Part | What the family should see |
|---|---|---|
| 1 | Start the setup again | "Start from the start" reads back what is saved, asks only what was never answered, plans a fresh week |
| 2 | Boxes | A separate box is its own meal; a box that is part of a meal takes that meal's dish |
| 3 | One person, one entry | Everyone is saved once, under the right relation; what someone says about themselves goes on them |
| 4 | Changing one meal | "No need for X" takes X off every plate it is on; the reply never claims what was not saved |
| 6 | This time, from now on, or an option | Each request is one of the three, the reply says which, an unclear one is asked |

Part 5 (Flock: the Personal Assistant stops asking planner setup questions in the DM once the planner has moved to the Family
group; Lata asked three times) is **out of this branch**. It goes on its own Flock branch.

## Non-goals

- Re-offering skipped questions on plan feedback (parked "skipped setup comes back").
- The Butler's in-place rebuild of family-a's planner (nutrition view); the updater only offers it the new version.
- Nutrition targets and portions as planner features (Navi's ask).
- Grocery, cart and order behaviour.

## Anti-goals

- The restart feels like "so many questions" again.
- A restart or a fix loses anything the family saved (needs, goals, cook visits, ratings, dishes).
- A one-off change quietly becomes a weekly rule, or a weekly rule is saved without the family being told.
- A family is asked "this time or always?" for something that is plainly one or the other.
- New people or meals are invented that the family never mentioned.

## Constraints

- Planner code in `apps/planner` only (marketplace repo). Flock is untouched in this branch.
- The read stays one model call per message. Meaning is read by the model; code applies, checks and words the result.
- Old homes upgrade in place: 5.2.2 and 5.3.1 data must load, including the duplicate people below.
- Tests derived from the family's words before reading the prompts (standing rule). Never run the full suite or a whole-server
  `tsc`; run the planner's own tests.

## Part 1: start the setup again

**Example (family-a, 8 Dec).** Mid-interview Jaya said "why are you asking me so many questions? can you please help me
directly with planning?" (5.3.1 already turns that into a quick plan plus an offer to go on). Later she said "lets start the
meal planning from start" and "do the meal planning setup again". The Butler answered "The setup's already saved". There is
no way back into setup once a first plan exists, so homes upgraded from 5.2.2 with unasked questions are stuck too.

**Design (owner's pick A).**
- The read gets `setup_restart: true` (beside `setup_continue`) when the family asks to do the setup or meal planning over.
  It stays false for changing a dish or re-planning a day.
- On it, code sets `setup.review = now` and clears `firstPlan`, `feedbackAt`, `settledAt`, `offer`, `paused` and `skipped`
  (they asked for the whole setup again). It keeps `answered`, the household, needs, routine, dishes and ratings.
- Status step `{ do: "review", known }` (the existing `knownOf` lines). The Butler sends one message with the saved outline
  and asks "what's wrong or missing?". It is handed out, so the next reply closes it. That reply is read as usual:
  corrections replace what they contradict.
- Then the normal before-first-plan flow: questions not in `answered`, the confirms, then `first_plan` for the whole fresh
  week from `firstPlanStart`. Its rows replace existing rows for those days.
- `setupFocus.ts`: wording for `review`; never "the setup's already saved" to a restart ask.

## Part 2: boxes

**Examples.**
- Navi (voice note, 8 Dec): "Chirag also takes a snack box to his school, which is different from what we eat in breakfast…
  fresh fruit along with maybe a pancake or a paneer pakora… which he can easily eat with his fingers." Dropped. In the
  interview: "a snack… other than breakfast and lunch". Dropped. Jaya complained three times.
- Lata (7 Dec): Yash's bus snack ("makhana or a peanut butter sandwich or a biscuit or a mixture") needed six corrections
  before a Bus snack meal existed ("have a separate column called bus snack").
- Counter-case, Lata: his school tiffin is "one side of the breakfast that is made in the morning, one side of fruit, five
  almonds and one walnut". The plan gave him different dishes (aloo tikki and jeera rice beside idli; pancakes beside besan
  chilla). Her words: "Yash's breakfast is not different from our breakfast", "we only need one breakfast item per day".
  Fruit drifted into lunch ("fruit is a part of breakfast").

**Cause.** `read.ts` and the verify prompt say a box is always "a packed plate of its meal… never a slot of its own".

**Design.**
- Read + verify: a box that *is* a meal ("his lunch goes in a tiffin", "one side of the breakfast") stays a packed plate of
  that meal (`routine.where` packed), with that meal's dish. A box the family calls separate or different ("different from
  breakfast", "other than breakfast and lunch", "a bus snack") is its own slot, named in their words, on the days given
  (Mon–Fri for school), with a time (their words, else judged), eaten only by that child. Its contents go in the slot's
  `usual` and as a need on the child.
- Plan: a packed plate of a meal takes that meal's dish. Only the extras the family named (fruit, nuts) are added, at the meal
  they named. No second main dish at a meal unless a saved rule asks for one (the upma → pancakes rule is one).
- The builder confirms a one-person slot gets planned. family-a's Snack slot has no plan rows; find out whether that is
  only because it was added after the plan.

## Part 3: one person, one entry

**Examples.**
- Navi: "We are a family of three, myself, my wife Jaya, and my four-year-old son Chirag". family-a now plans for four:
  `self` (Jaya), `wife`, `son`, `naveen`. Navi's quotes are saved under Jaya.
- Manish, in Lata's home: "my dad has lunch at home", "I also take my four eggs". family-b has both `father` ("my dad")
  and `father-in-law`, the same Appa. "No eggs or mushrooms" sits on only one of them, so the other was planned egg curry and
  Egg Satti Soru. "Four boiled eggs with his packed lunch" was saved on Lata.

**Cause.** 5.3's read names a new person by their relation *to whoever is speaking* (`read.ts` "A person node's id is their
relation to whoever is speaking"). Two speakers, two ids, one person.

**Design.**
- A person's id is their relation to **whoever set up the planner** (the owner, `self`). The speaker's relation, which Flock
  sends on each line (`relation`), translates their words: from the husband, "my dad" is `father-in-law`, "my wife" is
  `self`, "myself"/"I" is `husband`.
- What a speaker says about themselves goes on the speaker's own entry.
- Before saving a new person, code checks for an existing entry with the same translated relation or name and uses it.
- **One-off cleanup on prod** (by hand, backup first, owner's OK given; not a migration in code): family-b merges `father`
  into `father-in-law` (needs, `routine.where`, plate rows from today) right after 5.3.1 lands there, because his no-eggs rule
  is at stake; a "my dad" from Manish may recreate `father` until 5.3.2. family-a merges `wife` into `self` (`naveen` stays)
  after 5.3.2 lands.

## Part 4: changing one meal

**Example (family-b, 8 Dec, Manish).** After adding Egg Satti Soru to Saturday lunch: "just make steamed rice for dad on
saturday. No need for egg curry and separate egg, since the satti soru already has egg in it."

**Replay on 5.3.1.**
- These words, 3 runs: the read wrote "steamed rice for father; other family members as planned" every time. Egg curry and
  everyone's boiled eggs stayed. (5.3.1 did show only Saturday.)
- Clearer words, "Saturday lunch: no egg curry and no boiled eggs for anyone…", 1 run: the eggs went, egg curry stayed on
  every plate, and the reply said "Removed the egg curry and boiled eggs". Two plates were also marked packed on a Saturday.

**Design.**
- Read: a removal ("no need for X", "skip X", "no X") applies to every plate X is on at that meal, unless a person is named
  for the removal itself. The touch's `want` names removals explicitly ("no egg curry, no boiled eggs").
- Check: a removed dish still on any plate of that meal fails, and the meal is planned again (5.3.1 already checks what was
  asked to be there).
- For that meal, what was asked beats standing rules ("egg curry on weekends", each person's boiled eggs). The rules stay for
  other meals.
- The reply only claims what the saved plates show (code compares the reply's claims with the rows; on a mismatch the reply is
  worded from the rows).
- `packed` only where `routine.where` says so for that weekday.

## Part 6: this time, from now on, or an option

**Examples (family-b, 8 Dec, Manish).**
- A reel + "Add this rice for Saturday lunch option". It was saved as the standing need "Egg Satti Soru as an option for
  Saturday lunch", every Saturday, with no frequency. The quote saved was the Butler's paraphrase, not Manish's words.
- "just make steamed rice for dad on saturday…". It changed this Saturday and was *also* saved as a standing rule on dad.
  Neither was said to the family.
- Next week planned twice offline: one plan repeated Satti Soru *with* egg curry and everyone's boiled eggs again; the other
  had no Satti Soru. Repeats are random, and the pairing does not travel with the dish.

**Today.** The read has two buckets: touches (this plan) and needs (from now on), with "when it is unclear which, it is a
touch only". The model breaks that rule. There is no bucket for an option, and the family never hears what was saved.

**Design.**
- Three kinds, read per request:
  - **this time**: a touch on the planned meal only.
  - **from now on**: a standing need with its days.
  - **an option**: the dish goes on the family's dish list for that meal and day, with how often. Default **at most once every
    2–3 weeks** unless they say how often (owner's pick). The planner rotates it in. It is not a rule checked every week.
- **Unclear → ask** (owner's pick). One question with two buttons, e.g. "Just this Saturday, or every Saturday?". The planned
  meal changes now. Nothing standing is saved until they answer.
- **What goes with a dish travels with it.** "Satti soru already has egg, so no egg curry or boiled eggs, and steamed rice for
  dad" is saved on the dish. Whenever the dish comes back, those come with it.
- **The reply says which**, in one plain line: "Changed this Saturday only." / "Saved: every Saturday from now on." / "Added to
  your Saturday lunch options." Code words it from what was saved, not the model.
- **Rules can be seen and undone**: "what have you saved for Saturdays?" lists the standing rules and options, each with the
  family's own words, and any can be removed.
- Quotes are the family's own words, never the Butler's paraphrase.

## Approaches considered

- **Chosen: fix the read and add code checks**, part by part, in the existing read → plan → check → reply cycle. It keeps one
  read per message and puts guarantees (removals, claims, who, rule kind) in code.
- A second model call to classify each request (this time / always / option) before the read. Rejected: an extra call per
  message, and the read already sees the same lines and plan.
- The Butler decides restart, scope and rule kind with its own tools. Rejected: the planner owns its prompt and flow, and the
  Butler is a general agent that already got these wrong.
- Wipe and redo for restart (C), or re-ask every question (B). Rejected by the owner (A chosen).

## Tests

Each example above is a fixture of the family's real words and saved state (prod snapshots, copied locally, never committed
with personal data beyond what the fixtures need).

- **Offline, real models, 3 runs each, all 3 must pass**: every example message in parts 2, 3, 4 and 6, plus "phulka with paneer
  on Friday" (this time), "Fridays are always rolls" (from now on), "khichdi sometimes on Sundays" (an option), and the
  counter-case "Chirag takes his lunch in a tiffin" (no new slot).
- **Next-week plan** from family-b's state after part 6: Satti Soru not on every Saturday; when it comes, no egg curry or
  boiled eggs and dad has steamed rice; no one-off change repeats.
- **Unit tests** for code rules: restart state, review step, removal check, reply-claim check, person lookup, option rotation,
  packed only by `routine.where`.
- **e2e** on a local test stack (fake numbers only): a restart, Navi's voice note, Manish's Saturday messages, a week plan.

## Left to the builder

- Field and type names; where `setup_restart`, rule kind and dish pairings are stored.
- How "at most once every 2–3 weeks" is enforced (history window).
- Slot names and times when the family gives none.
- How the reply-claim check compares words to rows.
- Version bump to 5.3.2, CHANGELOG, catalog and tag at merge per the release routine.

## Rollout

One marketplace PR to `stage` after the owner tests on a local stack. Prod gets it on the next stage → v2 release. Then the
part 3 cleanup on family-a and family-b, by hand, with backups. Part 5 follows on its own Flock branch.

## Calls made after the builder review (owner to check)

1. **Restart and skips.** Skipped *questions* reopen (they asked for the whole setup again). A skipped *meal* ("leave
   breakfast") stays unplanned: the review read-back lists it as "not planned", and only their words reopen it.
2. **The ask's buttons.** The planner returns `question` plus `options` (e.g. ["Just this Saturday", "Every Saturday"]). The
   Butler already shows options as a `waiting-on-user` choice, so no Flock change. The pending choice is kept in `setup` (as
   `offer` is) so the next reply settles it; any reply that is not a choice leaves it as this time only.
3. **The dish list.** Use the planner's existing dish store that the plan already reads (`household_dishes` / `library`); the
   builder confirms which one feeds `make_plan`. If neither does, stop and report before adding a new plan input.
4. **Pairings.** Saved with the dish and named in the reply ("Saved: whenever Egg Satti Soru is made, no egg curry or boiled
   eggs, and steamed rice for dad"). Unclear whether it holds every time → asked, as in part 6.
5. **Legacy ids.** The person lookup matches an existing entry by name first, then by the translated relation, so speaker-made
   ids like `wife` are found. Remaining duplicates are left to the hand cleanup.
6. **family-a's empty Snack slot.** Fixed in 5.3.2 if the cause is in the planner and small; otherwise reported.
