# Meal Planner offline evals (slot model)

Two independent evals, scored against TRUTH written in slot-model terms (docs/slot-model-spec.md §2.1, §8), so setup and
planning are measured separately and on families other than the one a change was made for. No sim stack, no Flock: the
planner runs in-process and models are called over OpenRouter with Flock's app-model contract (key read from
`~/Developer/flock/flock-web-services/.env`, never printed).

Everything under `lib/` except `adapter.ts` is pure and imports no code from `server/` (`lib/catalog.ts` reads
`server/kinds.json` as data: kinds are the catalog's by definition, but the eval places dish names in it its own way): the scorers, the truth types and
the eval's own food vocabulary are written from the spec alone, with unit tests on a hand-made household
(`bun test evals/`). **`lib/adapter.ts` is the only file that touches the app** (spec §2.1 table/column names; ops
`apply_setup`, `make_plan`, `set_slot_day`, `add_dish`): adjust it there if lanes A–D name something differently.

| | Eval 1: input → constraints | Eval 2: constraints → plan |
|---|---|---|
| tests | `apply_setup` | `make_plan` |
| input | a simulated interview per household + Flock's household facts (incl. `household.weekly`) | TRUTH loaded as the setup saves it (slots with their meals, library with contains and kinds, rules; no past-week rows), the week's dated facts and guests |
| scored | `lib/score-setup.ts`, field by field | `lib/score-plan.ts`, plus two-vendor blind judges (`lib/judge.ts`) |

## Households

`households/h1–h8` (tuning set) and `households/heldout/h9–h12` (held out: never used to tune, run only with `--heldout`,
at milestones, on fresh chats). Each holds Flock's `household.*` facts (with structured `household.weekly`; nicknames on
`household.people`), the persona's facts and one correction, and TRUTH (`lib/truth.ts`):

- `slots`: main / custom / addon, `usual_people` (empty = everyone), `days`, `skip_days`; `optional` slots are accepted, not required
- `away`: weekly absences by slot and weekday (a person who carries the home lunch is *not* away); `lunchUnclear`
- `library`: one row per dish and slot, `frequency` (`daily` | `usually` | `sometimes` | `rarely` | `n/week`), `days`, `contains` overrides, `alsoSlots`, `unsaid`, `aka` (other names the family uses, Eval 1 only)
- `rules`: hard/soft, `what`, who/slots/days/items/to/frequency/per_meal/fasting_food, a `quote` pattern of the family's words; `noted` for what no weekday rule holds (Ekadashi)
- `meals` (design 06, the answer key): per slot, the meals the setup saves there as category combinations, in the app's
  MealTemplate shape (`tpl(["Rice", "Rice curry/Sambar", "Curd"])`, `tpl([kindPart("Dal/Rajma/Chole", { dish: "Rajma chawal" }), "Raita"], "2/week")`,
  `tpl([items("Muri")])`, `tpl(["Paratha", linked("Lunch", "Sabzi")])`, `tpl(["Dhokla"], { days: ["Sun"] })`). A kind part is a
  catalog kind with a sub-kind only where the kind has several, the family's `words` (lowercased, compared only where given)
  and `dish` (the dish of that kind they named; never on a staple kind); `items` only for dishes no catalog kind holds;
  `linked` for a box that takes one part (or the whole plate) of another meal. At most two mains a meal with their bread or
  rice and sides: a longer plate is one meal per main; no staple alone at a shared meal. A box or tiffin with no food of its
  own told is no slot at all: its people keep the family's meal (h18's breakfast box). Staple and own kinds are not written:
  they come from the catalog, as the app derives them. Every slot with dishes of its own has its meals; `households.test.ts`
  holds each meal to the app's own meals check (`adapter.ts` `mealReadErrors`: checkMeals + templateOf keep it as it is) and
  shape check (`checkMealShape`). No past week: the setup saves none.
- `week`: stays, trips and guests for Eval 2; `familyCooks`, `cook`
- `cuisines` / `cuisinesAlso`: the cuisine profile in catalog words; a dish's `kind`/`sub` where the catalog cannot place its
  name. Eval 2 loads slots.templates, library kind / sub / catalog_item and house.cuisines (adapter.ts).

Held-out: h9 Jain joint family with a morning cook and the grandmother's own early dinner; h10 single mother + toddler
(hybrid office days, the toddler's own dinner); h11 couple with alternate-week office days (lunch unclear), non-veg
weekends, lactose intolerance; h12 Bengali–Marwari home with a fish add-on for two and a diabetic vegetarian elder.

## Eval 1 — setup

```
cd apps/planner
bun evals/eval-setup.ts                          # h1–h8, new persona chats (~$0.02)
bun evals/eval-setup.ts --reuse-transcripts evals/results/<run>
bun evals/eval-setup.ts --rescore evals/results/<run>/results.json
bun evals/eval-setup.ts --self-test              # TRUTH vs itself, all 12 households, no model, no app
bun evals/eval-setup.ts --contains               # contains accuracy on the 40 labelled dishes (lib/contains-labels.ts)
bun evals/eval-setup.ts --heldout                # h9–h12
```

Fields: `slots_present`, `slot_kind` (incl. `addon_of`), `slot_people`, `slot_days`, `skip_days`, `no_extra_slots`,
`attendance` (weekday attendance, when the adapter can read it), `lunch_unclear`, `cook_days`, `cook_times`,
`family_cooks`, `placement` (each dish on its slot), `personal_placement` (a person's dish on their add-on/custom slot, not
the shared one), `no_wrong_personal`, `rows_on_right_slot`, `dish_frequency` (frequency + days per dish, `daily` too),
`no_unsaid_frequency`, `hard_rules`, `soft_rules`, `hard_soft`, `rule_frequency`, `no_unsaid_rules`, `rule_quotes`
(quote in the family's words), `hard_no_frequency`, `noted`.
Kinds model (25 Nov): `cuisines` (house.cuisines against TRUTH's `cuisines`: each must be read, one outside `cuisines` and
`cuisinesAlso` is a miss), `templates` (each TRUTH meal of a slot matched by a saved one with the same parts: kinds, a
sub-kind when both name one, TRUTH's words and dish where it gives them, a linked part by its meal and kind, a fixed-dishes
part by one holding one of its dishes).
Informational: `dish_coverage`, `template_subs` (a matched meal names TRUTH's sub-kinds), `template_share` (a matched meal
saves TRUTH's how-often), `templates_said` (each saved meal is one of TRUTH's). Contains: `accuracy`, `recall` (a missed yes lets a hard rule through), `read`, per tag.

## Eval 2 — plan

```
bun evals/eval-plan.ts                           # h1–h8 from TRUTH, judges anthropic/claude-sonnet-5.5 + openai/gpt-5
bun evals/eval-plan.ts --baseline                # code-only rotation of TRUTH's meals: the floor, and the scorer's self-check
bun evals/eval-plan.ts --perturb [kinds]         # thin_library, no_meals, misfiled, person_wrong_slot, missing_contains
bun evals/eval-plan.ts --from-eval1 <results.json> | --compare a b | --rescore <results.json> | --heldout
```

Gating fields: `filled` (every expected slot-day), `skips_kept`, `no_stray`, `attendance` (usual − weekly absences ±
stays/trips − fasts without fasting food), `guests`, `hard_rules` (per person on each slot-day, items vs contains,
**fail-closed**: a tag the loaded library never read counts as a break; the eval's vocabulary of the planned name always
counts), `guest_rules`, `from_library` (library, staple, or an allowed new dish), `new_budget`, `dish_frequency` (only the
family's own words limit a dish: its frequency in days across all slots, its named days), `daily_dishes` (a `daily` dish on
every slot-day of its slot), `soft_frequency` (cross-slot counts), `cap_rules`.
Kinds model (owner, 25 Nov; the twice-a-week cap and the 3-day window are gone): `no_early_repeat` (an item back in its slot,
Lunch and Dinner counted together for a kind the family has at both, while another of the family's items of that kind went
unused that week, unless their words on the dish allow it), `not_next_day` (the same item on consecutive days in its slot
group, or at lunch and dinner the same day), `real_dish` (no bare kind or sub-kind word: "Sabzi", "Dal", "Curry", "Poriyal",
except the family's own dish they fixed to a day or to every day), `no_new_kind` (a dish not the family's is of a kind their
own dishes at that slot are of; one the catalog cannot place fails), `own_share` (≥ 30% of the week's non-staple items).
A part the family named as a category (a kind part of a meal with no dish of theirs: "sambar", "a sabzi") makes the catalog's
items of it theirs at that slot (that sub-kind; for a coarse kind, the family's sub-kinds of it) for `own_share` and
`no_new_kind` (lead's rule, 25 Nov); the bare word itself still fails `real_dish`.
Kinds come from `lib/catalog.ts`: `server/kinds.json` read as data (no server code), placed by the eval's own matcher, with
TRUTH's `kind`/`sub` on a dish the catalog cannot place ("Bhindi").
Staples (exempt from rotation; lib/staples.ts): a dish of a catalog staple kind (roti, rice, curd, bhakri) its slot's meals
name (TRUTH's and the loaded ones), and `daily` dishes; the setup saves no past week, so history makes none. A plate is whole
when it is one of the slot's meals, holds a whole meal of theirs, or is as full as their meals there. Tracked, not gating:
`shape` (dish count per slot-day within ±1 of the mean parts of the slot's meals).
Facts: hard_breaks, new_dishes, family_dish_share, unmet, flagged.

## Eval 3: nutrition

How tracking, portions and targets run for each family (spec `docs/specs/2026-12-15-planner-nutrition-design.md`), on the prod
tier models (`appModel({ prodTiers: true })`, `live-families.ts` UPSTREAM). **Costs real money** (OpenRouter): a full run is
6 families × 3 runs × (5 plans + a portions call), plus a replay of each recorded conversation every run. The plan's executor
runs `--labels` and one family once; the full run is the owner's.

```
bun evals/eval-nutrition.ts --labels                      # numbers read on 15 labelled dishes (~$0.01)
bun evals/eval-nutrition.ts --only family-a --runs 1      # one family once
bun evals/eval-nutrition.ts [--runs 3] [--only a,b] [--concurrency 4]   # every family, 3 runs (the owner's run)
```

- **Families**: every `families/*.json` (seeded with `seedFamily`), `server/core/fixtures/owner-v5-11-home.json` (tree and
  routine, default weights and bars), and the recorded conversations `museglow-2dec` and `shiva-v5-5` (chats, not homes:
  replayed through tell with `scripts/replay-v5.ts` each run, and the home it saved seeded like the others). Each plans the 7
  days after its fixture's last planned day with make_plan, five times on fresh homes: **baseline** (tracking off),
  **inform** (the family's tracking on: everyone counted, no targets), **firm-protein** (and the first adult
  `protein_g min 60`), **firm-carbs** (and an elder, else the first adult, `carbs_g max 150`), **soft** (and the first adult's
  need "More protein", no target). Any number is a firm target (owner, 15 Dec); words with no number are a soft need. Tracking is
  one switch for the family (owner, 16 Dec), written on the household node; portions, targets and the soft need on the person
  nodes; the read is not under test. Default portions: one call a run on everyone usually home.
- **Reported**: each person's stage and default portions; per scenario the revise rounds and model calls by purpose next to the
  baseline's, per-person day totals, the target gaps on the first plan (the plan answer before any revise, with the numbers the
  run read) and on the saved plan, and the usual-dish share (planned dishes found in the plans before the window, the routine's
  fixed dishes, or the routine's own words for the slot). The soft scenario reports that adult's average protein a day beside
  inform's (no bar: a soft need is the scorer's to judge). A firm run may make one `suggest` call (dishes found for a gap left);
  it shows in the calls by purpose.
- **Bars** (exit 1; every scenario of every run must plan, or no bar passes): inform uses the baseline's revise rounds ±0 on ≥ 2 of 3 runs (every run when fewer); no
  planned dish that no plan or revise answer of the run named (code never adds or renames a dish; a found dish counts once a
  revise answer named it); the two firm scenarios close or shrink ≥ 50% of their first plans' day gaps across families (no gap on any family's first plan is "not judged" and fails); each child's and toddler's default bread and rice below every adult's,
  where a family has both. `--labels`: median % error ≤ 20% for kcal and protein over all 15 rows, a row not answered or in a
  measure that will not convert counting as an infinite error ("n of 15 scored" is printed); a nutrient whose reference is 0
  has no % error and is left out of that nutrient's median (listed in the report).
- **Labels** (`lib/nutrition-labels.ts`, unit test `lib/nutrition-labels.test.ts`): per-serving references from INDB (the
  IFCT 2017-based recipe databank) and IFCT 2017, each row citing its code, the serving it was scaled to and the density
  assumed for a volume; `verified: false` rows (toor dal, a proxy; paneer bhurji; curd) are reported apart. The test runs outside bunfig's
  `evals/**` ignore: `bun --config=<an empty bunfig.toml> test ./evals/lib/nutrition-labels.test.ts`.
- Out: `results/nutrition-<timestamp>/` (`nutrition-labels-<timestamp>/` for `--labels`), `report.md` + `results.json`.

## Guards (`bun test server/`)

`server/evalGuards.test.ts`: (a) no eval household person/family name in model-facing text (server strings and templates,
`server/**/*.md`, the manifests); (b) no regex of weekdays, kinship words or less/more in `server/setup.ts`,
`server/makePlan.ts` (or `server/setup/`, `server/plan/`), outside the allowlisted `server/quoteLint.ts` and
`server/db/constants.ts`; today's 2.x regexes are listed in `GRANDFATHERED` for lanes B/C to delete as they rewrite.
`server/quoteLint.ts`: spec §4.2's day/count lint (`needsReread`, `lintLibrary`), tested in `quoteLint.test.ts`.

## Results (slot model)

`results/` holds the runs (`results.json` with every setup, transcript and week, and `summary.md`). The 2.x runs from before
the slot model were removed (they scored tables that no longer exist).
`results/setup-2026-11-231555`: setup v2 before tuning (the baseline); `results/setup-tuned-fresh` and
`results/setup-heldout-tuned`: after the how-often read and the scorer/persona fixes of 23 Nov (a whole-house avoid kept per
person counts; any row of a dish on its slot may carry its frequency; "veg" = "vegetable" and `aka` in dish names; the persona
never adds a how often the facts don't give).

## Nutrition evals: four households with kids (16 Dec)

Owner scope (16 Dec): the main use case is families with kids, so four households, vegetarian × non-vegetarian, × one kid /
two kids (`evals/nutrition/households/`; generic names, no real family). Each household's lines and truth were written from
the family's words before reading the read or plan prompts. All three run on **prod's models** (`lib/prod.ts`: read, verify,
numbers on fast = DeepSeek V4.1 Flash, reasoning off; plan and revise on GPT-6.1 Terra; prod's decision scorer
`typesafe/jev-1.14`), with Flock's household facts (ages) given to the app, the **web search stubbed** (every search answers no
results, so suggest runs on the model's own knowledge; each report says how many searches were stubbed), and the commit SHA in
every result. Judges are Anthropic's (`anthropic/claude-sonnet-5.5`): a vendor the planner does not run on, blind (no arm
names). `--fake` runs everything end to end on fake models with no paid call: plumbing only, its scores mean nothing.

| household | who | checks spread on it |
|---|---|---|
| `veg-one-kid` | Tamil vegetarian (no egg): Meena 38 (speaker), Ravi 41, Anu 7, Paati 70; tracks the family | "Anu eats 3 idlis", an elder's portion at one meal, a soft "more fibre" for the child, a firm carbs max for the elder, child below adult |
| `veg-two-kids` | North Indian vegetarian (no egg): Neha 40, Rohit 43, Kabir 14, Isha 9, Dadaji 74 (diabetic); tracks the family | firm carbs max, soft "more protein" for a teen, "don't give Kabir paneer for protein" (a hard No paneer), an elder's phulkas at lunch, everyone else told their numbers only |
| `nonveg-one-kid` | Bengali non-veg: Riya 34, Sourav 37 (lifts), Rimi 5; tracks the family | firm protein min, "don't add soya chunks for his protein", his weekday office lunch away, "around 1600 calories" (a max of 1600) |
| `nonveg-two-kids` | Hyderabadi non-veg (halal): Sana 38, Imran 42, Ayaan 13, Zoya 6, Ammi 68; tracks the family | soft "more protein" then a reworded repeat (saves nothing, plans no meal, "already noted"), the child's roti at dinner, Saturday dinner out, teen above child |

```
cd apps/planner
bun evals/eval-nutrition-read.ts --fake                 # plumbing, no paid call (likewise eval-nutrition-plan.ts, eval-dish-numbers.ts)
bun evals/eval-nutrition-read.ts --only nonveg-one-kid --runs 1   # calibrate on one household first
bun evals/eval-nutrition-read.ts [--runs 3] [--only a,b] [--concurrency 4] [--no-judge]
bun evals/eval-nutrition-plan.ts [--runs 3] [--only a,b] [--concurrency 4] [--no-judge]
bun evals/eval-dish-numbers.ts [--runs 3] [--tier <tier>]
bun evals/eval-recipe-key.ts <label>=<results.json> ... [--out <dir>]            # saved runs re-scored against the key, no model call
bun --config=<an empty bunfig.toml> test ./evals/nutrition/scorers.test.ts       # the pure scorers (28 tests)
bun --config=<an empty bunfig.toml> test ./evals/nutrition/recipe-key.test.ts    # the recipe key and its scorer (9 tests)
```

A fresh worktree has no `node_modules/@flock/*`: `bun install` in `apps/planner`, then put `@flock/app-kit` and
`@flock/app-sdk` there (flock `origin/stage`: `flock-app/packages/app-kit`, `flock-app/server/src/app-sdk`).

- **Read** (`eval-nutrition-read.ts`, `nutrition/score-read.ts`): seeded with tracking off and no targets or portions; the lines
  go one turn at a time through `tell` alone (update_plan never runs). Code: the family's tracking switch on (on the household
  node, never on a person); each number one target (right
  node, nutrient, bound, value); no twin need beside a number; no extra target; a wish with no number one soft need and no
  target; "No X" a hard need on the right node (gating), with an exclude shape (reported); family portion rows per dish (count,
  meal when said) and no others; the meal away saved (a where rule "out" on those weekdays, or the slot's off day); only the named
  nodes change; no node added; the repeat saves nothing, plans no meal and says already noted; a tell makes no plan, revise,
  score or suggest call and at most one numbers call. Judge: each saved wish keeps what was asked (one call per household per
  run). Bars: tracking, targets, hard rules, right person every run; the rest ≥ 2 of 3.
- **Plan** (`eval-nutrition-plan.ts`, `nutrition/score-plan.ts`): seeded with the read truth already saved
  (`nutrition/build.ts expectedTree`), 7 days planned twice on fresh homes, **baseline** (no tracking, targets, portions or
  nutrient wishes; hard rules and meals away kept, so only nutrition differs) and **tracked**; then the family's set_tracking off
  and on for the one read-back. Code: no forbidden word on any plate it must not be on (the eval's own lists, fail-closed;
  the app's own check reported beside); `still_short` names every gap left on the saved plan and nothing else; no dish the
  model did not name; numbers against the recipe key for the planned dishes it covers (a name goes to a key dish by its words,
  `nutrition/dishes.ts dishFor`): kcal within ±25% of the key on ≥ 65% of them and protein on ≥ 55% (`score-key.ts KEY_BAR`),
  on the **mean** of the household's runs' shares, not each run (`meetsKeyBarMean`; each run's share is shown; a
  dish the key does not cover is not scored, the judge looks at its numbers); the family's portions kept and counted; default
  portions in stage order; the read-back's shape (everyone named once with their stage, "you" for the speaker, day, meals in
  order, a line a person under each meal, a person away from a meal left out, a portion on each dish); meals away never counted or cooked. Judge (one call per household per run): hidden ingredients that break a hard
  rule, implausible numbers for dishes the key does not cover, per person where the read-back reads wrong for them; and one blind pairwise call per soft wish
  (tracked vs baseline week for that person, A/B order alternated), with the nutrient's shift per day as a number. Reported
  across households: firm gaps on the first plan closed or shrunk (proposed bar ≥ 50%), soft pairs won by the tracked week
  (proposed ≥ 60%), usual-dish share both arms, calls and cost per arm. Cook once (owner, 19 Dec; reported, no bar;
  `score-plan.ts cookOnce`, `targetDays`): distinct dishes per meal (mean and max, by meal), dishes on one plate whose person
  stated nothing for that meal (no hard need, no soft need naming the meal, no family portion there, no box), each minimum
  target's whole days met, and the light meal's kcal. Households: the four, `light-dinner-protein` (live run 6) and `cook-once`
  (live run 13: a soup dinner, a light dinner with an 80 g protein target, a child's fuller dinner).
- **Dish numbers** (`eval-dish-numbers.ts`, `nutrition/dishes.ts`): 45 dishes (South 12, North 13, East 8, West 8, everywhere 4;
  veg, egg, non-veg) through the numbers call alone, as the planner asks it, with one person per life stage (2, 8, 15, 35, 72)
  asking a default portion of each. **The bar is the recipe key** (owner, 16 Dec: `nutrition/recipes.ts`, 2-3 recipes a dish from
  popular home-cooking sites, raw grams valued with the bundled USDA foods; scored by `nutrition/score-key.ts`): a dish is right
  within ±25% of the key's kcal and, separately, its protein, per unit in the key's measure (a volume answer converts through ml;
  a piece for a katori dish, or a dish not answered, counts as off). **Proposed bar, on the mean of the runs: kcal on ≥ 65% of the 45
  dishes and protein on ≥ 55%** (`KEY_BAR`, `meetsKeyBarMean`: each run's share averaged; a run's own share is shown but does not
  gate, so run-to-run spread of a dish or two does not fail an unchanged prompt; a run that fails to answer still fails). It is set from the fast tier's three runs with the home-kitchen numbers prompt (kcal 73/71/69%,
  protein 71/67/58%), and every earlier path's run falls under it (whole-dish guess kcal 53-64%, protein 38-47%; the ingredient path
  before that prompt 42-58% / 36-53%). Also by code: each stage's default portion in its band (`dishes.ts`, by kind of serving)
  and the stages in order, and the model's grams per kind of ingredient over the key's. The hand-written kcal and protein bands
  (`ranges.ts`) are retired. `eval-recipe-key.ts` re-scores saved dish-numbers runs, and plan runs that saved
  `facts.dishNumbers`, against the key offline.

**Calls, cost, time (estimates, before calibration; prices move):**

| eval | calls a run (all households) | 3 runs | cost (3 runs) | wall clock (3 runs, concurrency 4) |
|---|---|---|---|---|
| read | 20 tells × ~1.5 (read, verify, ≤ 1 numbers) + 3 judge ≈ 33 | ≈ 100 | < $0.50 (DeepSeek Flash; ~9 Sonnet judge calls) | ~5–10 min (turns in order within a household; a read is 5–30 s) |
| plan | per household ≈ 8 baseline + ~20 tracked (plan, 3–6 revise on Terra, numbers, contents, ~1 suggest, decisions) + ~1 set_tracking numbers + ~2 judge ≈ 33; × 4 ≈ 130 | ≈ 400 (≈ 100 of them decisions) | ≈ $4–10 (mostly Terra plan/revise; ~21 Sonnet judge calls ≈ $0.40) | ~15–25 min |
| dish numbers | 1 numbers call (45 dishes × 5 stages, one batch) | 3 | < $0.05 | ~1–3 min |
