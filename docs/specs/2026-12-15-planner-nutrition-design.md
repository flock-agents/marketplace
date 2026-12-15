# Meal Planner: nutrition per person (design)

Status: awaiting owner approval · 2026-12-15 · flowchart: https://claude.ai/artifact/Nh1mGH37UJmYSAnVXm9RTz

## Why

Families on the planner follow diets, usually high protein, high fibre, low carb. They want each tracked person's
calories, protein, carbs, fat and fibre for every meal cooked at home and every day. The planner first **informs**: "this
is what your current plan gives you". A target is **just another preference**: code adds up and reports, like it reports a hard-rule break today, and the
model decides. Nothing is ever marked failed.

The planner is a kitchen manager, not a fitness app (owner). It counts what comes out of this kitchen, and nothing else.

## Goals

- For each tracked person: kcal, protein, carbs, fat and fibre per home meal, plus a day total of their home meals.
- The same dish gives the same numbers on every day and every page.
- What the family says shapes how hard the planner tries (see "Targets: three levels").

## Non-goals

- Meals away from home: an office lunch, eating out, ordering in. They aren't counted, aren't estimated, and don't make a
  day "partial". People track those themselves.
- Working out anyone's target (no weight, age or BMI questions, no recommended intake). The family says the number.
- Logging what people actually ate.
- A food-composition database or ingredient amounts.

## Anti-goals (it fails even if it works)

- Code changing the plan: swapping a dish, changing a serving, deleting a dish. Code adds up and reports; the model decides.
- Numbers that drift: the same dal at 9 g protein on Monday and 14 g on Thursday.
- New questions or numbers for people who never asked for tracking.
- The planner telling someone to eat more or less. Portions are the person's own; the planner changes dishes only.
- A guidance target overriding what the family eats (dropping their rice and idlis to chase protein they only "would like").

## Approaches considered

1. **The scorer writes the numbers** for each plate. No extra call, but the numbers drift, so no real check.
2. **Each dish's numbers per serving, saved once; each person has portions; code multiplies and adds.** *Chosen by the
   owner.* Same numbers everywhere, a repeat dish costs nothing, a family can correct a dish once.
3. **A food database plus ingredient amounts.** No ingredient amounts, and home recipes vary. Dropped.

## Decided with the owner

- Approach 2. Code sums and checks; a miss is a **finding** (like a hard-rule break today); the model decides every
  change. Code never modifies the plan.
- **Opt-in per person.** Offered in the message after the family OKs the first plan: "Great. Want me to track protein,
  carbs and calories for anyone?" (the first-plan message stays the plan plus "say OK", 10 Dec rule). Also turned on later
  in chat ("track my protein"). Nobody tracked: no extra model calls and nothing new anywhere.
- **Portions are saved for everyone, tracking or not** (owner, 15 Dec: families mention them anyway, and they help the
  planning). Whatever a family says ("I eat 3 rotis for dinner", "Ankita eats 2", "Appa has 2 parathas") is saved on that
  person as a specific count, at any time, and the plan step sees these counts for everyone.
- **Default portions only for tracked people.** When tracking turns on for someone, the model sets their usual per-kind
  portions by life stage: toddler, child, teen, adult, elder. The stage comes from Flock's household people (age, child
  group), else an age in what we know about them, else their relation (father-in-law → elder), else they're sized as an
  adult. Their needs and any family-said counts go in too. No weight or height. The message that turns tracking on reads them
  back in one line ("I've assumed Dad has 3 rotis, 1 cup rice, 1 bowl dal and 1 bowl sabzi. Tell me if that's off.").
  Changed in chat any time ("Dad eats 4 rotis").
- **Only home meals count.** A day is that person's planned home meals (packed boxes cooked at home count).
- **Targets: three levels** (owner: it's a judgement call; protein and rice-and-idli food can't always both be had):
  1. **Inform (default, no target words).** Totals shown. Nothing checked, nothing revised.
  2. **Guidance** ("try to keep it within 150 g carbs", "have more protein"). A soft target, fed back as a preference (owner,
     15 Dec: "try to have more protein" is feedback to replan, not information only). Code's finding on the day's gap sends
     that day's changeable meals to revise, within the same 4 rounds, told it is a preference: come closer by swapping
     dishes, never break a hard rule or need, never drop the family's usual dishes to chase it. A round that shrinks the gap
     is kept only if its weighted score total is not lower than the best so far, so it never outweighs the family's usual
     food. A gap left after the loop is logged only; nothing is marked failed.
  3. **Firm** ("must stay under 150 g carbs, doctor's orders"). A hard preference, handled exactly like a hard rule today:
     code's finding sends that day's changeable meals to a revise round with why, and the model may compromise on usual
     dishes. Still guidance to the model: code never changes the plan, and a day the model can't fix is just shown with its
     numbers.

## Design

### Data

- **Dish numbers**, on the dish's `library` rows (kept the same on every row of the dish, like contents and video):
  `nutrition_kind` (the portion kind, below), its `unit` (a household measure, below), and per one unit: `kcal`, `protein_g`, `carbs_g`, `fat_g`, `fibre_g`,
  `nutrition_by` (`model` | `family`). A family correction is never overwritten by the model.
- **Portion kinds** (closed list): `bread` (per piece: roti, phulka, paratha), `rice` (per cup cooked), `dal_curry` (per
  bowl: dal, sambar, rasam, any gravy), `dry_sabzi` (per bowl), `side` (per bowl: raita, salad, chutney portion),
  `one_dish` (per cup: biryani, poha, upma, pulao, pasta), `pieces` (per piece: idli, dosa, egg, cutlet), `drink` (per
  cup), `sweet` (per piece or bowl). *Builder-check call:* one count per serving unit was wrong ("3 rotis" would
  also mean 3 idlis and 3 laddoos).
- **Household measures** (owner, 15 Dec: estimate what isn't countable in bowls, cups and spoons; no plates; only
  countable pieces have no size). Closed list with fixed sizes: `piece` (countable: roti, idli, dosa, egg; no size),
  `bowl` (a bowl, 150 ml), `cup` (200 ml), `tbsp` (15 ml), `tsp` (5 ml). Every dish's numbers are per one of its measure:
  Phulka per piece, Toor dal per bowl, rice per cup, poha per cup, tea per cup, sugar per tsp, ghee per tsp. A count said
  in another volume measure ("half a cup of dal") is converted by code through ml; a piece never converts to a volume
  (that count is skipped, the next one used).
- **Extras on a dish** ("2 tsp sugar in his tea", "1 tsp ghee on Appa's rotis", "a tbsp of honey on her oats"): a portion
  row with `extra` (the item) on a dish, at a meal or any meal, counted as the total at that meal. Code adds the item's
  numbers (read like any dish: sugar per tsp) to that person's plate whenever that dish is on it. Saved for everyone like
  other counts.
- **Portions** (on every person's tree node, `householdStore`): `portions: Portion[]`, `Portion = { dish?: string; kind?:
  PortionKind; extra?: string; meal?: string | null; count: number; unit?: Measure; by: "model" | "family"; said?: Said }`
  (a dish or a kind, never both; `extra` only with a dish; `unit` defaults to the dish's own measure).
  Family rows come from what anyone says, tracked or not; model rows are the defaults for tracked people, per kind, no meal,
  replaced when the family gives a count for the same thing.
- **Tracking** (on the person's tree node): `nutrition: { on: boolean }`. Groups with no person nodes can't be tracked.
- **Which count a dish on a plate gets** (most specific first): an amount in the dish's name ("Four boiled eggs") → the
  person's count for that dish at that meal → for that dish → a saved include-with-count need (older homes: "Kabir has
  three idlis") → for that kind at that meal → for that kind → 1. A family row always beats a model row at the same level.
- **Targets** are new: `{ id; who; nutrient: "kcal" | "protein_g" | "carbs_g" | "fat_g" | "fibre_g"; min?: number;
  max?: number; level: "guidance" | "firm"; said }`, kept beside the tree's needs but with their **own check path** (the
  existing `codeChecked` / `validShape` / `shapeBreak` only handle hard per-plate food rules, and must not see these).

### Where the numbers come from

1. **A numbers read (model, batched).** One call returns `nutrition_kind` + per-serving numbers for every dish that has
   none, catalog dishes included (the contents call never sees catalog dishes, so this can't piggyback on it). It runs:
   once over every dish in the shown plan when tracking turns on; after the first plan of a run and after each revise round
   for new dishes without numbers. Only when someone is tracked. A dish is read once ever.
2. **A plate's numbers (code):** each dish on a person's plate × their count for the dish's kind. Which count wins: an
   amount in the dish name ("Four boiled eggs") → a saved portion need ("Kabir has three idlis") → the person's default.
   A dish without numbers yet is "unknown", never zero, and makes that day partial.
3. **A day's numbers (code):** the sum of the person's home plates that day. Away meals simply aren't in it.
4. **A correction in words** ("our dal has paneer in it", "it's about 200 kcal"): the read step returns the new numbers
   itself (no extra call), saved as `family`.

### In the plan cycle (cycle.ts → loop.ts)

| Step | Added |
|---|---|
| Read (model) | saves targets with their level from the family's words; "track X" / portion changes / dish corrections update the stores |
| Plan (model) | input shows everyone's family-said counts ("Appa: 2 parathas") and, only when a tracked person has one, their targets in plain words ("Dad: aim: at least 60 g protein; firm: at most 150 g carbs", an aim read as a preference), so the first plan leans toward them; on revise, code's day findings are the meal's reasons ("Dad, Tue: 39 g protein of their 60 g a day", a preference for a guidance target) |
| Numbers read | per-serving numbers for dishes without them (above) |
| Code checks | sums per person per home meal and day; a gap to a target is a finding naming that day's changeable meals, which sends those meals to revise (firm: handled like a hard-rule finding; guidance: as a preference) |
| Score | **the live scorer is the decision model (`decide.ts`)**: each tracked person's plate question shows its numbers; firm targets are not asked of it (code checks them). The LLM scorer (`score.ts`) gets the same lines for parity |
| Revise | a firm gap goes to revise like a hard-rule finding; a round is kept only if hard findings don't grow and the firm gap shrinks or other scores improve. A guidance gap goes to revise as a preference and ranks last: a round that shrinks it is kept only if the weighted score total is not lower; with no shrink, the higher total wins. Scorer prompts still say numbers and aims never lower a plate's score |
| Unfixed | logged only, nothing said or marked (owner: no day is marked failed; the numbers speak) |
| Save | nothing new on plates: numbers are derived on read, so a portion or dish correction updates every page |

A change to someone's portions or targets re-checks that person's upcoming days, the same way a newly saved hard rule does
(`changeScope` takes it as input). A chat edit to one meal checks only the days it touches.

### Where it shows

- **Week page:** new per-person rows for tracked people: each home meal's numbers beside their plate, a day line ("home
  meals") beside the person's target if they set one, "partial" when a dish has no numbers. No pass/fail marks. Built from the shared UI library.
- **Plan message (WhatsApp):** day totals for tracked people only, one short line each per day (this is the "inform").
- **Portions and targets:** read back and changed in chat in v1 (there is no Family page today).
- **API:** `GET /api/plan/nutrition?from&to` for the page and tests.

## Cost

- Nobody tracked: no change.
- Someone tracked: one backfill numbers read when tracking turns on, then only new dishes; numbers in the plate questions;
  firm misses can use revise rounds. Measure tokens on the evals before release.

## Testing

- Unit: plate and day sums, kind counts and precedence, unknown dishes, away meals excluded, guidance gaps sent to revise
  and kept only where the score total holds, firm gaps sent to revise, family corrections winning.
- Evals (apps/planner/evals, `flock-balanced`): households with inform-only, guidance and firm targets (high-protein
  vegetarian with rice-and-idli food, a diabetic elder with a firm carb cap, an untracked child). Expectations written from
  the family's words before reading any prompt. Score: firm gaps closed after the loop; guidance households' usual food kept.
- Accuracy: spot-check phulka, toor dal, rice, paneer bhurji, poha, idli against a standard table once; within ~20% is fine.

## Left to the builder

- Field names, where `nutrition` and targets sit in the stored JSON.
- The numbers-read prompt and JSON shape.
- The Week page rows' layout within the existing components.
- How the read decides guidance vs firm from words (default guidance unless the words are firm).
