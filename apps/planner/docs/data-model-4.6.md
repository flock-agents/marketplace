# Meal Planner data model 4.6

What is stored, what is derived, and where the model can grow without a rewrite.

## Versions and migrations

- `house.data_version` records the data version a home is on. Null means 4.5 or older.
- `server/migrations.ts` keeps the migrations in order, oldest first. Each one runs once, inside a single commit that also sets the version. It writes a before/after count to the log and tells the family nothing.
- The first migration is 4.5 to 4.6. It turns plate slots into plate rules (`migratePlates`) and saved dish types into plate words (`migrateTypeRows`).
- To add a version, add a migration at the end of the list. A migration that has shipped is never changed.
- The older one-off moves keep their own markers: `migrateMeaning`, `moveRegulars` and the 2.0 profile move.

## What is stored

| Record | Where | Key | Notes |
|---|---|---|---|
| People, profiles, cooks, stays | their tables | row id | unchanged |
| Meals | `slots` | row id | 4.6 keeps only the home meals. A person's own meal or box is a plate rule now. |
| Plate rules | `rules`, `what` = `own` or `packed` | row id | Typed by kind (`plates.ts` `PLATE_KINDS`, `plateRuleOf`). `refs` holds `{ who_id, meal_ids }`. `who` and `slots` are display names, healed from the ids at every plan. |
| Food rules | `rules` | row id | unchanged |
| Exceptions | `house.setup_state.exceptions` | `id` | Typed by `kind`. A kind or field from a later version is kept as it is and ignored when read. |
| The family's dishes at a meal | `library` | row id (name plus meal unique) | A dish type never stays a row. Its word moves onto the meal's plates. |
| Household dishes | `household_dishes` | row id (normalised name unique) | The household catalog layer (below). Unknown fields are kept in `data`. |
| Planned days | `slot_days`, `slot_dishes` | row id | One meal is one set of dishes. A person's own dish is a dish of that meal with `for_people`. |

Rules for every record:

- Fields are only ever added.
- JSON records keep unknown keys through every read and write: `rules.refs`, `household_dishes.data` and the exceptions.

## What is derived, never stored

- A person's plate: the meal's dishes they may eat, plus their own dish on its days.
- A packed plate's line on the week ("<name>'s box: ...").
- The pseudo-meals the read and the family's words use (`plateMeals`). They are rebuilt from the plate rules for each read.
- Whether a name is a dish or a dish type (`dishType.ts`).

## The household catalog layer

- The shared catalog (`kinds.json`) sits underneath. The household's dishes sit on top (`household_dishes`): a dish the catalog lacks, or their own recipe of a shared dish (`base`).
- `useHouseholdCatalog` loads the active entries at boot, at every plan, update and feedback run, and when a plan is scored. From then on `catalogItem`, `matchDish`, the ingredients and the tags read the merged view, so plans, rule checks and shopping all see it.
- A new dish is added from the model's read of its facts and checked first (`checkDish`):
  - it is a real dish, never a dish type;
  - its kind and sub-kind exist in the catalog;
  - it is not a dish the catalog or the household already has, by normalised name; a near spelling is a close call;
  - its contents fit what the family said.
- A dish that fails a check is `pending`, with the reason, and is used nowhere until `confirmHouseholdDish`.
- Recipe and ingredient overrides for a shared dish work through `base`. The family editing them through chat is for later.

## Dish types

A dish type is never planned as a dish. The catalog's own data decides which names are types:

- a kind word on its own, or the kind's own sub-kind word, unless the kind is a complete dish, a staple, or has one bare dish;
- a regional word, or a meal name;
- one ingredient on its own, unless the family keeps it as a dish of theirs.

A kind word next to words the catalog does not know ("usual sabji") is only a hint. The model decides it once, and both the decision and any disagreement are logged:

- if it is a kind of dish, it becomes a plate word and gets filled with a real dish;
- if it is a dish, it joins the household layer.

Enforcement happens in four places:

- the fill skips type rows;
- the score has a `real_dish` gate;
- a before-send check takes off any type a repair left;
- the migration moves saved type rows onto the meal's plates.

## Extension points

- **Building blocks** (batter, dough, masala, paneer, pav): `household_dishes.parts` is reserved for them. Each would be ordered premade or made at home, with a lead time. Nothing reads it yet, so shopping and prep can start using it without a schema change.
- **Plate kinds**: add the kind to `PLATE_KINDS` and teach `ownSlots`/`packedOn` to read it. A version that does not know a kind leaves its rules alone.
- **Exception kinds**: add the kind to `EXCEPTION_KINDS` and `KIND_DEFAULTS`. Older versions keep the record and ignore it.
- **Rule refs**: `refs` takes more ids, such as a dish id, without a schema change.
