# Meal Planner: architecture

<!-- The part above "This app" is shared by every kit app and kept identical: its source is flock-agents/marketplace docs/marketplace-guide/kit-app-architecture.md. -->

## What a kit app is

A private `fullstack` app: a React page built with Vite (`src/`), a Hono backend run by bun (`server/`), one SQLite database per app, and a copy of Flock's component library in `src/flock/`. The backend mounts the Flock app kit (`@flock/app-kit`), which gives every kit app the same data routes, settings, samples, change log and chat hooks, so an agent that knows one kit app knows them all.

## Request lifecycle

1. The browser opens `/a/<app-id>/` on Flock. Flock serves the built page from `dist/` and adds the viewer's identity to every request; the page never sees a cookie or token.
2. The page calls its backend with relative paths (`./api/...`). Flock proxies `/a/<app-id>/api/*` to the app's own port; the backend is `server/index.ts`, bundled to `server/index.js` at build time, started as `bun server/index.js` and watched at `/api/health`.
3. `createFlockApp()` (`@flock/app-sdk`) gives the backend its Hono router and environment; `mountKit(flock, { schema, seed, ... })` opens `$APP_DATA_DIR/app.db`, syncs the Drizzle schema, runs the boot import or the seed on a first start, and mounts the kit routes:
   - `/api/_data/<table>` (GET with `?field=value&sort=-created_at&limit=&cursor=&q=`, POST, PATCH `/:id`, DELETE `/:id`), `/api/_data/_schema` (tables, columns, allowed values, route hints for private tables), `/api/_data/_events` (server-sent change events), `/api/_data/_changes/...` (undo), `/api/_data/_samples/clear`;
   - `/api/_app` (name, icon, `display`, `settings`) and `PATCH /api/_app/settings`;
   - `/api/health`, `/api/_me`, and the chat and approval relays the paired agent uses.
   The app's own routes (`server/*-routes.ts`) are mounted on the same router beside them.
4. Every write is stamped `updated_by` (`user:<id>` or `agent:<id>`), recorded in the kit's `_changes` table so the page can offer Undo, and announced on `_events` so open pages update live.

Agents write through the same routes with `curl` and an `X-Flock-Agent` header; the per-app section says which routes and values each app expects.

## Where things live

| Layer | Where | Notes |
|---|---|---|
| Page shell | `src/App.tsx` | `AppShell` with the page list, nav, the side `AgentChat` and its starter prompts; reads name, object, accent, starters and labels with `useApp()` |
| Pages | `src/pages/*.tsx` | One file per page; shared helpers and tone maps in `src/pages/shared.ts` |
| App CSS | `src/App.css` | The app's own styles and accent override, with theme tokens only (no raw colours) |
| Component library | `src/flock/` | `ui/`, `theme/`, `objects/`, `COMPONENTS.md`, `CHANGELOG.md`, `VERSION`: written by the assemble step, never by hand |
| Backend entry | `server/index.ts` | `createFlockApp()` + `mountKit()` + the app's own routes |
| Tables | `server/db/schema.ts` | Drizzle tables, each spreading `kitColumns()` (`id`, `created_at`, `updated_at`, `updated_by`) |
| Allowed values, settings, people | `server/db/constants.ts` | Statuses, stages, slots, categories; `SETTINGS` declarations with their checks |
| Sample rows | `server/db/seed.ts` | Runs once on a first boot with empty tables and no import |
| Own routes | `server/*-routes.ts` | Totals, derived values and rules `/api/_data` cannot enforce; tested in `server/*.test.ts` |
| Manifest | `flock.app.json` | Name, icon, description, version; the platform fields; the kit fields (`pages`, `tables`, `objects`, `nav`, `chat`, `labels`, `settings`, `privateTables`, `titleFromName`); `useCases` |
| Generated catalogue | `catalog.json`, `row-schema.json`, `settings.json` | Written by Flock's `gen-schemas` from `schema.ts`, `constants.ts` and the manifest: the planner's view of the app (tables, columns, allowed values, settings and their rules), the JSON Schema an import is checked against, and each setting's declarative rule. Regenerate, never edit |
| Fixtures and tests | `e2e-rows.json`, `tests/`, `server/*.test.ts` | The end-to-end import fixture; pure tests runnable from the package; server tests run inside the built app |
| Build | `package.json` `app:build` | `bun install && tsc --noEmit && vite build && bun scripts/bundle-server.ts` |

## Build and deploy

Flock builds an installed copy, never the package in place:

1. **Assemble** (`"assemble": true`): copy the package to the app's source dir, copy the component library and the manifest's `objects` into `src/flock/`, add `scripts/bundle-server.ts`, and write the platform fields of `flock.app.json`. `@flock/app-kit` and `@flock/app-sdk` are supplied into `node_modules` by Flock, at the version this Flock speaks.
2. **Build** with `buildCommand` (`bun run app:build`): type-check, build the page to `dist/`, bundle the backend into one file. The result is `.flock-out/` (`dist/`, `server/index.js`, `flock.app.json`, `row-schema.json`), the only thing deployed (`deployDir`).
3. **Start** `bun server/index.js` in the deploy dir, wait for `/api/health`, pair the app with its agent (`config.requires.agent`), and commit the source into the paired agent's workspace as `hosted-apps/<app-id>`.

The app's id and name are not baked into the build: a kit runtime is built once per package version and shared by every copy of it. The page reads them at run time from the installed copy's `flock.app.json` through `GET /api/_app` (`useApp().name`), and Flock fills the `__APP_NAME__` token in `index.html`'s `<title>` each time it serves the page (`AppShell` never sets `document.title`; the title is the page's fallback name). A package with its own build command gets `FLOCK_APP_ID` / `FLOCK_APP_NAME` in the build's environment; the `__APP_ID__` placeholder in `package.json` is a legacy fallback for prebuilt packages that still carry it. A kit app names its package by its slug.

A bundled backend cannot load native modules or read files next to itself at run time (`import.meta.dir`); use neither.

An installed copy that nobody edited follows its package and the component library: a new package version, or a Flock upgrade with a newer library, rebuilds it. Once the owner or their agent has changed the copy, nothing moves until the owner asks for the update from the app's settings.

## How to add things

**A page.** Add `src/pages/<Name>Page.tsx`, list it in the `pages` array in `src/App.tsx` (id, `label("nav.<id>", fallback)`, icon) and render it on its hash route. Give it `label("title.<id>", fallback)` for its heading. Add the id to `pages` and the two labels to `labels` in `flock.app.json`. `nav: "auto"` shows no nav for one page, top tabs for two to four and a side nav for five or more.

**A table.** Add a `sqliteTable` in `server/db/schema.ts` spreading `kitColumns()`, export it, and add its name to `tables` in `flock.app.json`. It appears in `/api/_data` and `_schema` at the next start; the app's own schema decides, and the sync applies it as the code says at every start. Removing or renaming a table or column drops its rows at the next start, so settle the shape before real rows exist. Put its sample rows in `seed.ts`, keep an allowed-value list in `constants.ts`, and regenerate `row-schema.json` and `catalog.json`. A table only the server may write goes in `mountKit`'s `privateTables` (hidden from `/api/_data`, with a route hint); a column the server derives goes in `serverColumns`.

**A setting.** Declare it in `SETTINGS` in `server/db/constants.ts` (`key`, `type`, `default`, `label`, `scope: "owner"`, and a `check` for anything beyond the type), passed to `mountKit` as `settings`. Repeat the declaration without the check in `flock.app.json` `settings`, then regenerate `settings.json` and `catalog.json`. Pages read it from `useApp().settings`, server code from `kit.settings.get(key)`; the owner or an agent changes it with `PATCH /api/_app/settings`. A bad value answers 400 naming the field; the default must pass its own check.

**A routine.** The paired agent does the recurring work and writes the result through `/api/_data` (a dashboard reading, a reminder drafted from overdue invoices): set the routine up on the agent, and point it at the routes and values the per-app section names. An app that needs its own scheduled work can declare `routines` in `flock.app.json` (see `apps/slack-desk`); pairing installs them on the agent.

**An object** (the sticker in the header or on a card). Pick one from the library with `find-object.sh`, add it to `objects` in `flock.app.json` so the assemble step copies it, and use it by name.

## Samples and import

- **Samples.** On the first start with empty tables the kit runs `seed.ts` and marks every row it wrote: `/api/_data` returns them with `"_sample": true`, pages show them lighter with a Sample chip and a banner offers **Clear samples** (`POST /api/_data/_samples/clear`). Editing a sample makes it the owner's; clearing keeps a sample that a real row points at. Keep the seed as it is and never put an owner's data in it.
- **Import.** When Flock installs the app with the owner's details already known, it writes `data/.flock/import.json` (`{ importId, by, settings?, rows, samples?, noSeed? }`) before the first start. `mountKit` applies it in one transaction after the schema sync and before any route answers: every row (parents first, `$ref` following the links `schema.ts` declares with `.references()`), the settings, and `samples` marked as samples instead of the seed. A failed import leaves the tables empty and is reported on `/api/health`. `row-schema.json` is what the request is checked against, and `e2e-rows.json` is the fixture the end-to-end flow imports.

## What must not be edited

- `src/flock/` is the component library's: the assemble step and every library update overwrite `ui/`, `theme/`, `COMPONENTS.md`, `CHANGELOG.md` and `VERSION`. App-only objects added to `src/flock/objects/` are kept. Put the app's own CSS in `src/App.css` with theme tokens.
- The platform fields of `flock.app.json`: `type`, `access`, `spa`, `apiPrefix`, `buildCommand`, `buildDir`, `deployDir`, `processConfig`, `config.requires`, `assemble`. The deploy is a bundle; do not add a prune step or a `--watch`.
- `scripts/bundle-server.ts`, the generated `catalog.json`, `row-schema.json` and `settings.json`, and the kit's own `_` tables in the database.
- The name, object, accent, starters and labels are read at run time from `display` in the installed copy's `flock.app.json` (`GET /api/_app`); what `App.tsx` passes after `??` and the second argument of each `label(key, fallback)` are only fallbacks. When `display` sets a value, change it there, or the change in code never shows.

## This app: Meal Planner

**Not customizable** (`"customizable": false` in `flock.app.json`): nobody changes an installed copy's code. Flock refuses a
redeploy of changed code, and its update puts this package's code back over any changed copy. The copy's data, settings,
routines, title and labels stay the owner's. "How to add things" above applies to this package in this repo only.

A household's week of meals, what the family needs to buy gathered into one cart per shopping app, a guess at what is running
out for each item, and saved recipes. The agent reasons (plans, answers the questions, copies carts to the apps, checks out);
the app stores, estimates, builds the carts and runs the clock.

**Meal Planner 5 (`server/core/`, design in `docs/v5-core.md`).** The meals run on one cycle (`core/cycle.ts`): read (one
model call, saved as read: no second check call, owner 11 Dec), plan, score, revise, then the answer's facts (no reply call
since round 4: the Butler writes the reply); the model judges meaning, code only stores. The read answers `plan_ok` (the plan accepted, also
with a question beside it or "for now"; sets `setup.settledAt`) and `plan_range` (days the family asks to have planned, filled
where nothing is planned, in the turn's one message). A node upsert that brings only `said` or `about` is stored but changes
no plan (`edits.ts changesAnything`). Revise may rewrite a shown meal only when it was asked, or a need this message saved or
changed (`changedNeeds`, by content) breaks there. Only questions actually put to the family are kept (`setup.questions`,
`keepQuestion`) and shown to the read as its open questions. The setup status returns `usable` (first plan accepted) and, from then,
`share_with` (adults in the tree, spouse first) for Flock's share offer with `family.shareReason`.

**Files, one job each.** `server/index.ts` mounts the kit (`settings`, `routines`, `keepTables: OLD_TABLES`; no seed) and
the routes; `agentOps.ts` maps each operation to one of those routes, so the agent and the pages pass the same checks;
`agent-guide.md` is the `guide` text; `db/schema.ts` the fifteen tables; `db/constants.ts` the closed lists, the settings,
the estimate's tuning and the 2.0 table names; `family.ts` people, the house row, the cook and shopping apps;
`slotStore.ts` the slot model's typed rows, reads and writes (slots, slot-days with dishes and ingredients, library, rules)
and its derived values (staples, looks like, recent); `meals.ts` the week as the pages read it and a planned week's close;
`update.ts` the Butler's write path (update, plan, feedback; feedback is one edit read, `judge/planEdit.ts`, over the whole plan with each meal's candidates: the meals to change, what to remember (through update), the points needing no change with why, at most one question, the facts that are no edit; `planEdits.ts` reads what code notices about each edit as findings (`judge/findings.ts`), asks the model once about new ones and applies its answer, saves them in one write, and the rest of their weeks handed to the same pipeline as meals it only checks (kept unless they no longer work)): one read of the new lines only (`readPrompt.ts`: the saved household in short, the last few lines, the new ones; it answers a change set) applied by `read.ts` (shape checks, the stores), the same during setup and after it, calls sent while one reads read together; `apply_setup` goes through the same read (what a word means is the read's, never code's: no word lists); `ruleScope.ts` a rule's meaning by its fields (one rule per meaning, an avoid of no food); `setup.ts` the shared pieces (the model's JSON read leniently, Flock's household facts and placeholders, the contents read, the household in plain words); `makePlan.ts` the week's plan (`make_plan`, spec §5): the judgements before it all at once (the calendar's entries, habits, dish types, what dishes contain, guests' rules, how often dishes come, which notes show; the four readings of the family's words one request), the fill (candidates, and plates only for a test's fake model), every meal of the range chosen by the model in one request (a range over 4 days split by days, asked at once), the whole plan scored at once (how its dishes are made first, then the four score sections and the cook's time in one request, split by days past 120 plates and sessions) beside the ingredients, several questions in one request keep each its own instructions, input and answer in its own section (`jointCall.ts`), and an operation's answer says its model calls by purpose (`timing.by_purpose`, logged); the plan made to converge (`planLoop.ts`: while anything fails and under 4 rounds, every failing unit, a person's plate, a meal, a whole cooking session, the meals a variety problem or a requirement names, chosen again in ONE request with why, scored again, the round kept only when the plan is better with no met requirement broken; what still fails diagnosed by the model and asked as one question, never settled silently), one save (`route/savePoint.ts`, which refuses only a write outside its scope or a changed meal the reply does not name) and the message. What code notices (a dish against someone's hard rule, a dish not listed, a dish type, one dish twice, a dish at another meal that day, a new dish past the week's) is a finding for the model (`judge/findings.ts`, every prompt carrying them says they are code's observations and may be wrong): the model decides and its decision is applied; the hard rules and the findings are scored by the model's plate question, and a score it never answers is unknown, never code's verdict; a change or one day is the same steps for those meals with the rest kept and shown around them. A model call with no answer is tried again after a wait; a plan the model still gives no choice for is not planned by code: it answers that it is taking longer and saves nothing; `changes.ts` the later changes of spec §6 (`set_slot`,
`set_slot_day`, `add_dish`, `set_rule`, `set_setting`, `record_made`) and the answer to the next-day question
(`record_feedback`, §5.7), each re-planning only the slot-days it touches, never one the family edited or said was made; `planDays.ts` its slot-days in code (who eats each
slot each day: usual people, `household.weekly` with setup's weekday lunch winning, the Family Calendar's `get_events` or
`household.dated` read by one fast call, fasts, skip days, edited slot-days kept) and the SDK feature-detection
(`ctx.household.get`, `ctx.apps.op`); `planChecks.ts` its code checks and the walk (the plates' parts and must-have rice or
bread, staples incl. `daily` dishes, new-dish budget, hard rules per person with `not_for` and fail-closed contains, allergies
vouched by the family's plates or read carefully, days and at most two days a week across slots, no main twice a day, soft
counts), the feasibility pre-check; `dishText.ts` a dish in one line; `regulars.ts` `set_regular` as a way to state an item's cycle, and the move of old everyday items into item cycles;
`items.ts` items, their events, order history and the answers; `estimate.ts` the estimate and an item's cycle as pure functions; `cart.ts` carts
and their life; `cartRoutes.ts` the cart operations and keeping each app's own cart in step; `reminder.ts` what a reminder
says and does; `products.ts` remembered products and pack arithmetic (g, ml, pc); `recipes.ts` saved recipes;
`dishBook.ts` each dish's video and how it went, by its name across weeks, on its library rows; `messages.ts` the texts the agent sends word for word; `dates.ts` local dates; `gate.ts` the family gate and the 2.0 profile; `score/` the meal plan score (design 07: the factor catalog, the gates, the four scores, each meal's prep window, the household's score profile and its change log in the private `score_profile` and `score_log` tables; make_plan scores the variety's first few templates of each meal and keeps the best valid one, and flags a meal none makes work; `GET /api/plan/score?from&to` for tests and the harness, never shown to the family; `score/plates.ts` each meal's complete plate, learned per meal and per person who differs, kept in the score profile's `plates` and checked by the full-plate gate); `mainFoods.ts` a dish's main foods (no potato twice in a day); `notes.ts` the plan's standing notes, one "All week" line per person or group;
`judge/` the model's judgements of a plan (round 17): `mealChoice.ts` the range's meals chosen by the model in one request from candidates code prepares (all passing the hard rules, never a dish type; a meal re-planned by a change shown as it was), checked (only listed dishes, everyone fed, no dish twice, the week's new dishes, how often a judged dish comes): a meal not right asked again once, alone, with why, an extra new dish asked again alone with the meal's other dishes kept; `notes.ts` whether a person's note is shown on the plan; `requirements.ts` the family's checklist read by the model from what is saved (kept by its exact input); `score/sections.ts` the plan's four score sections in one request (each person's plate: complete, its dishes going together, their needs and requirements; each cooking session's effort; the whole plan's variety; each requirement met), kept by their exact inputs and combined by the score with the household's weights, a formula only where no answer came (never a failure); `modelTiers.ts` the one table of each call's tier; `routines/` the four routines; `orderJobs.ts` an order's unpaid and stuck jobs; `testkit.ts` boots the app for tests. Pages (`src/pages/`): `WeekPage` + `DishPanel`;
`ShoppingPage` with `CartPanel` (one cart per app) and `OrdersList`; `PantryPage` and `ItemPage` (Snooze, "Don't ask about
this" and "Comes on subscription" with an optional who-delivers-it: a subscription is a pantry item's setting, shown as
"Subscription · the milkman" and never in a cart or asked about; no separate list); `RecipesPage`;
`FamilyPage` (people and the cook, edited in place; the slots and the food rules, shown). The app has no Settings page of its own: the
main app, the fallback and Order without asking are manifest settings (group "How we order"), shown on the Settings tab
Flock's AppShell adds for the owner; `Thumb.tsx` (a product's picture, a dish's play button); `shared.ts` and `format.ts`.

**Nutrition per person (`core/nutrition.ts`, `numbers.ts`, `nutritionText.ts`; design in `docs/specs/2026-12-15-planner-nutrition-design.md`; eval 3 in `evals/README.md`).** Opt-in per person: `nutrition: { on }` on the person's tree node, offered once (`NUTRITION_OFFER`, `messages.ts`) after the family OKs the first plan, or turned on any time in chat. Nobody tracked: no model call, no prompt line, no message line, no page row. Each dish's numbers per one household measure (`kcal`, `protein_g`, `carbs_g`, `fat_g`, `fibre_g`; measures `piece`, `bowl` 150 ml, `cup` 200 ml, `tbsp`, `tsp`; kinds `bread`, `rice`, `dal_curry`, `dry_sabzi`, `side`, `one_dish`, `pieces`, `drink`, `sweet`) are estimated once by the model (`numbers.ts`, batched, at most 40 dishes a call) and kept as JSON `DishNumbers` in the `library.nutrition` column (`dishBook.ts`; the same on every row of the dish; `from: "family"` is a correction the model never overwrites). A correction in the family's words ("our dal has paneer", as `dish_contents` or `nutrition.dishes`) names its dish by `contents.ts dishSaid`: the dish of that very name, else the one dish on the plan ahead (then in the dish book, `libraryNames`) whose name holds the words said, a staple's other words counting (`nutrition.ts stapleWords`); that dish's contents are kept and its numbers are estimated again in one call with their words (`readNumbers` notes), kept as the family's. None or several fit: nothing is kept, the reply says so in code's words (`keep.ts noDishLine` / `whichDishLine`), and the read's own "saved" line for it is not passed on (owner, 15 Dec). A dish with no numbers is unknown, never 0, and makes that person's day partial. Portions (`portions` on every person's node) are saved for everyone from what anyone says; the model fills defaults by life stage for tracked people only and the turn reads them back, to the person speaking as "you" (`keep.ts speakerId`), anyone else by name; the planner never changes portions, only dishes. A plate's numbers are derived on read (`plateNumbers`, `dayNumbers`): each home dish on the plate, status `cook` only, times the person's count (most specific first), so a correction shows on every page; meals away are not counted and never make a day partial. Targets (`NutritionTarget`, one per person and nutrient) are only the numbers the family states, kept beside the needs with their own check path (`nutritionFindings`). Any number is a firm target (owner, 15 Dec: "about 1800 kcal", "try to keep carbs under 120" and "strictly 60 g" alike; code decides, the read gives no level, and a stored `level` is ignored): a gap names that day's changeable meals and goes to revise like a hard rule; the round is kept only if hard findings do not grow and the gap shrinks or other scores improve. Words with no number ("more protein", "lighter dinners") are an ordinary soft need on the person, judged by the scorer like "more paneer"; a number is saved once, as the target only (`edits.ts numberOnce` drops a need the same read saves with the target's nutrient and number). A change to a tracked person's portions or targets re-checks their meals when they have any target; tracking with no target changes no dish. Scorer prompts keep `NUMBERS_INFO_ONLY`: numbers never lower a plate's score on their own (gaps reach revise through code's findings), but the scorer may use them to judge a soft need about nutrition the family stated. Code never changes a plan and nothing is marked failed. A target gap still left after a revise round on meals the message may change (`loop.ts` `suggest`, once a run): one web search for the gap furthest off (`suggest.ts searchFor`: built by code from diet facts only: cuisine, vegetarian/vegan/eggless, up to four foods of hard "no X" rules (food words only, `SEARCH_FOODS`: "No sugar, diabetic" gives sugar), the meal's kind (`mealKind`: breakfast, lunch, dinner, snack, never the slot's own name) and the nutrient's way, never a name, age, health reason or faith; `model.ts sdkSearch`, `platform.search("web")`, optional, unavailable on an older Flock) and one `suggest` call (balanced, task plan) that reads the snippets beside the family's dishes and returns 3 to 5 real dishes in the dish book's shape; code drops any a hard need keeps off by name or contents (`hardNeedBreakList`), keeps the rest as `library` rows with `suggested` 1 and origin `planner_suggested`, numbers and contents cached (`dishBook.ts keepFoundDishes`; never in `libraryNames` or the prep question's dish list), and the next revise gets them as "Dishes found for this gap" (`plan.ts`), usable up to what `newDishesPerWeek` has left once the new dishes already on the plan are counted (`loop.ts newOn`). One search a message (`cycle.ts searchedFor`: the last family line read; tell and its update_plan share it). A target still missed is the answer's `still_short` (round 4, `facts.ts shortOf`: "you" for the sender) and, once, the offer of the found dishes the plan did not use (`dishOffer`, `dishOfferLine`; kept in `setup.dishOffer`, every dish offered in `setup.dishesOffered`). The offer, and a correction's which-dish question (`setup.whichDish`), reach the next read as the planner's own open questions (`cycle.ts plannerAsks`: ids `dish_offer`, `which_dish`; kept with `keepQuestion` too after the first plan), so a bare "yes" or "the lemon one" is read as their answer. The family's next reply closes it; the read's `dishes_yes` true takes them up (`takeUpFound`: `suggested` 0, origin `suggestion_kept`, listed in the plan prompt's dish notes as theirs, not a new dish) and says `dishesAddedLine`. Shown as a line per tracked person per day in the plan message, on the Week page (`WeekPage.tsx`, `nutritionLines.ts`: under each meal's dishes, one line per tracked person's plate, and the day's totals with their aims as the first line of the day's first meal; whole numbers; owner, 15 Dec), and by `GET /api/plan/nutrition?from&to` (dates `YYYY-MM-DD`, at most 92 days). Round 3 (owner, 15 Dec): a dish name's leading count is a serving count only when no weight or volume word follows it (`nutrition.ts nameCount`, `AMOUNT_WORD`: "100 g", "2 cups", "half a bowl" are never counts), and `MEAL_RULES` keeps amounts out of dish names. Every new dish counts against `newDishesPerWeek` (`loop.ts` with `familyDishes` from `cycle.ts`: a dish any plan or revise round named new, a found dish or one saved new earlier, never one in the dish book, the history, the family's words or a plain staple; `newIn` orders the week's new dishes: earlier messages, then meals not changeable, then by date); the ones past the allowance are a code finding `tooNew` on the changeable meals that hold them, sent to revise and ranked like a hard finding, and the dishes saved new are that count. A dish book row the planner makes from a read (contents, numbers, prep) has origin `planner_made` (`dishText.ts PLANNER_MADE`) and is not in `libraryNames` until a rating keeps it (`rateDish`). `planner_tell` lines may be `from: "butler"`, the Butler's own note (`routes.ts tellLines`: `note`, stored as ASSISTANT, kept beside Flock's chat), shown to the read as "Butler's note (context only)" and never saved. Tracking turned on again re-reads the kept model rows back with no call, and `changeScope` re-checks only for a changed target or portions. A need on a person whose own text names a nutrient they have a target for and a number is dropped (`withoutNumberTwins`: at every `applyChanges` and at `planLoop` entry, so never scored). A soft nutrient wish on a tracked person saved in a message gets `baseline` (`needBaselines`: their mean a day on the plan before the message), and the decision model's range-need question shows before and now with `WISH_MET`; the verdict stays the scorer's. The read-back is grouped by meal (`kindsByMeal`, `messages.ts readBackByMeal`, `amountText`: fractions in words, whole numbers as digits), the answer's view, its "Tell me if that's off." an ask (`portions`); gaps and the offer say "you" to the last speaker (`cycle.ts lastSpeaker`) (a fallback re-plan of owed meals clears its gaps; code's own gap check only when the message changed someone's nutrition). Review fix round, then the owner (15 Dec: "new" is new to this family): with the family's dishes known, a dish counts as new, labelled or not and catalog or not, unless it is theirs: in their dish book (not `planner_made`, not an untaken suggestion), the history, their own words (a variation of a two-word dish they named, or one word away from a dish of theirs: "Toor dal tadka" for their "Toor dal"), or a plain staple. Meals of earlier messages in the week count by all their dishes (`weekNew.outsideDishes`). Meals dated within 14 days of the first plan's first day (`setup.firstPlan.from`; no first plan yet: this run's start) are not counted or held to the allowance (`LoopInput.newFrom`); the 5.7 upgrade (`upgrades.ts plannerMade`) marks `family_added` rows saved new when planned and never kept (no rating, no family contents or numbers) as `planner_made`; a run says only gaps new or worse than at its start, or of someone its re-check is about, and update_plan's own check only for the owed change's people; only a soft, day-wide need naming the target's nutrient and its own number (±10%) is dropped; a plate wish's need question carries its baseline too; found dishes reach a revise only up to the allowance left; `lastSpeaker` only for a line read in the last half hour; tracking turned on for the first time ever re-checks with a target; a Butler's note is never the last question asked.

**A line is read once, by its id (round 4).** `cycle.ts message` keeps each read line in `setup.read` by its message id and its words with the time (`t:<words>@<ms>`): a line with an id is new unless its id was read (the same words with a new id are a new message); a line with no id is new unless the same words were read within `WORDS_SEEN_MS` (10 minutes, a retried call). Keys from before 5.7 carry no time and no longer match.

**A chat turn answers facts, never the reply (round 4, owner 15 Dec; `core/facts.ts`).** `planner_tell`, `planner_update_plan` and `planner_plan` answer what is so, and the Butler writes the reply in its own words; the planner owns only how the plan looks. No chat-turn answer carries `message`, `messages`, `post_message` or `instructions`, so the reply is the Butler's whether or not Flock adds its "send word for word" rule (it does so only for an answer with `post_message: true` and a `message`). The fields: `saved` (short plain phrases of what this turn stored, worded in code from the saved rows: needs, slots, options, "Saved for this Friday only.", tracking on/off, daily targets, the family's portions, `nutritionSaved`; the read's own lines only when the household changed and code worded nothing), `changed` (`[{ day, date, meal, from, to }]`, `changedMeals`: the meals whose dishes differ from the plan as the turn found it; a dish of some people's own is "X for Name"; days planned new are not changes but `planned: { from, to }`), `still_short` (`[{ person, what, day, date, have, aim }]`, `shortOf`, "you" for the sender: this run's gaps, every tracked person's gaps on the days the view shows, and the gaps of people whose own tracking, targets or portions the message changed; nothing on a turn that shows and changes nothing for them), `ask` (`[{ id, text, options?, exact? }]`: `question`/`confirm` the read's own, `choice` with `options`, `first_plan` (`FIRST_PLAN_CLOSE`), `setup_offer`, `nutrition_offer`, `dish_offer`, `which_dish`, `portions`, `rules_pick`, and `grocery_apps` with `exact: true`: its words are matched when they come back, `grocery.ts carriesGroceryAsk`, so it is asked as worded and the focus says to ask it now, `setupFocus.ts GROCERY_IN_ANSWER`), `view` (the template the Butler sends unchanged as its own message: the plan's days by `render.ts messageText`, at most `MAX_CHAT_DAYS` 5 with each tracked person's numbers line and the rest named as on the Week page, the Week page link last when the whole plan is shown; a person's portions read back by meal; a numbered list of saved rules; null when nothing is shown), `notes` (anything else that is so: a removal still on a plate `stillOnLines`, "Already noted: …", a correction not kept, the plan not made or not checked just now, what the Week page is), `sources` (who said each rule, for "why is this in the plan?"), with `send_to` beside a view, and `plan_update`, `next`, `confirm`, `question`/`options`, `focus`, `then_send` as before. `ok: false` answers carry `notes` (`PLAN_NOT_READY`, `COULD_NOT_UPDATE`), never a `say`. Canned sentences are gone: "The plan already fits that.", "Great, here's the rest of the week", "Updated the plan:", the Week page line as a message, and the reply model call (`reply.ts`, the `reply` purpose) with its words checks; the rare clash question the reply used to ask is not asked (ruling, round 4). Kept as exact words: the order and reminder messages, the Sunday routine's week message (no Butler turn), the re-offer (`then_send`) and the setup focus's own quoted questions.

**A need said again changes nothing (round 4).** `loop.ts changeScope` compares needs by what they ask (`needContent`: without `said` or `baseline`) and every item by its content whatever its field order, after dropping from the saved household the needs `withoutNumberTwins` drops at every save; so a need restated with a new quote ("X needs a bit more protein too") or tracking turned off by tell owes no meals and makes no plan call (live: 26 meals owed, 19 to 29 model calls, a search, 68 s). Its answer is a note, "Already noted: <need>.", never also the read's own saved line.

**The dish book keeps only the kept plan's dishes (round 4).** `planLoop` holds every numbers and contents read of a run (`heldNumbers`, `heldContents`; they answer `of` meanwhile, so a round is scored on its own numbers) and writes them to the dish book only when the run ends, only for the dishes on the plan it keeps; a dropped revise round's dishes are never written (logged "numbers of dropped rounds not kept"). A row made for a dish in the family's own words (`loop.ts familyWorded`: their tree, routine and dish notes, a variation of a dish they named, or their history) is theirs (`theirs` on the read: origin `family_added`), else `planner_made` (`dishBook.ts keepReadNumbers`, `keepReadContents`; also `cycle.ts`'s read of a tracked plan's numbers). The 5.7.1 data step (`upgrades.ts dishOrigins`) makes a `planner_made` row whose dish is in the family's kept words (tree, routine, their chat lines kept) `family_added`. It leaves the older `family_added` rows a read made before 5.7 (ruling: nothing on a row tells them from a dish named at setup, plans that held them are rewritten and only the last chat lines are kept).

**A read-back says each portion under its own meal (round 4).** `cycle.ts readBacksOf` picks, for each kind on the person's plates at a meal, the row the plate count uses (`nutrition.ts servingsOf`): their row for that meal, else their row for no meal in particular, never another meal's row (live: "3 rotis at dinner" was read back at breakfast; this replaces review M1's fallback to any meal's row). A kind with neither is counted as one serving by default and not said. The everyday kinds are said in their general word ("rice", "dal", "sabzi") except bread: a bread other than a roti staple is said by its own name (`messages.ts portionsText`'s `general`; live: a paratha was "2 rotis"). Root cause of the live "others' dishes": none; the son's own plates held the soup and salad, and the read-back lists each kind at a meal across the plan's days by its most frequent dish (`kindsByMeal`).

**Tracking on or off: `set_tracking` (round 4).** `set_tracking { person, on, who? }` (`agentOps.ts` → `POST /api/tracking` → `cycle.ts setTracking`, in turn with tell) turns one person's `nutrition.on`: no read of the family's words, no plan, score or search, nothing owed. The person by node id or name, as the chat names them. On: `saved` ("Tracking on for X."), the person's model portions read back by meal as the `view` (`readBacksOf`) with the `portions` ask, and their daily targets still missed on the plan ahead as `still_short`. With no model portions yet (tracked for the first time; fix round C1, owner: defaults by life stage, read back when tracking turns on): the one `portions` call (`assumePortions`), then one `numbers` call for the plan's dishes with none (`readUnknownNumbers`), and the read-back in this answer, so no later unrelated message carries it or that person's gaps; a failed portions call keeps nothing and a note says so (tell fills them later). `who` (optional): the sender, said to as "you" (else the last speaker within 30 minutes). An open `NUTRITION_OFFER` question is closed by it. Off: `saved` only; portions and targets stay. Already as asked: a note, nothing saved; no such person: `ok: false` with a note. It is a setup tool too, so a yes to the offer during setup works. Tracking that comes with a target or a portion ("track my protein, at least 75 g") still goes to `tell`.

**Tables** (all public; lists are JSON text, dates `YYYY-MM-DD`, times `HH:MM`, local; the slot model,
`docs/slot-model-spec.md` §2). `people` (child | adult | elder; portions, diet, allergies in their own words) · `house` (one
row: the cook, connected apps, `history_synced` per app and reader, `sync_session_id`, `profile_to_structure`,
`intro_sent_at`, the check-in times, notes, `setup_state`: what apply_setup read beside the rows, for a correction's diff) · `slots` (unique name; main | custom | addon with `addon_of`; usual people,
days, weekly `skip_days`, planning `order`) · `slot_days` (one per date and slot, unique; who it is for, guests, occasion,
`skip` eaten_out | ordered_in, `status` planned | confirmed, `edited`; a setup seed example has no date and is confirmed) ·
`slot_dishes` (in order; `new`, `feedback_asked`: 1 asked, 2 answered; a note) · `dish_ingredients` (item, amount, unit, per slot dish; the SQL
name avoids 2.0's `ingredients`) · `library` (one per dish and slot, unique key + slot: frequency, days, `said` (the family's words for them, sent to the plan call), `contains` and
`contains_read` tags, origin setup_named | family_added | planner_suggested, suggested, untried, offers, disliked, and the
dish's video and ratings, kept the same on every row of a dish) · `rules` (hard or soft, what, who, slots, days, items, to,
frequency, per_meal, fasting_food, the family's `quote`) · `regulars` (retired: its rows became item cycles, nothing reads
it) · `items` (one per thing bought: unit, `subscription`, `dont_ask`, `snoozed_until`,
the cycle the family stated (`stated_amount`, `stated_days`), the cached estimate: usual amount, lasts days, product, app,
last bought, run-out, confident; and `image`, the shopping app's picture of it) · `item_events` (a paid purchase, or a line
the app put on the cart taken off, `removed`; before 5.6 also answers and asks, read as nothing now; each tagged counted |
early_buy | your_answer | one_off | not_counted) · `orders` (a cart;
`reminder_key`) and `order_lines` (source everyday | meal | low | added; every line has its
`for_date`, its delivery day) · `products` (one per item and app) ·
`saved_recipes`. Derived, not stored (`slotStore.ts`): a slot's history (its seed and past slot-days), staples (dishes in
≥60% of its last 14 history rows with dishes), looks like (≤6 seed and confirmed rows) and recent (any status). The
setting `new_dishes_per_week` (0, 2, 4 or 7; 2 until set) caps a week's new dishes. The old plan's tables (`plan_meals`,
`dishes`, `dish_items`, `dish_book`) and house lists (`rules`, `extra_slots`, `order_in`, `meal_examples`,
`cooking_days`) are gone, with no migration.

**Operations** (31). `guide`; the family: `set_person`, `set_cook`, `set_shopping_apps`, `apply_setup` (the whole setup
at once: slots, rules, library, seed slot-days, the cook; called again with more replies it applies only what they changed); the plan: `make_plan { week_start, household? }` (the slot model, spec §5); later changes (spec §6, `changes.ts`):
`set_slot`, `set_slot_day`, `add_dish` (with the contains read before it answers), `set_rule`, `set_setting`, `record_made`,
`record_feedback`; items: `set_regular` (the older way to state a cycle), `import_order_history` (about 8 orders and 80
items a call, one app a call), `record_bought_outside`, `set_item`, `set_subscription`,
`remember_product`; the reminder and carts: `get_reminder` (afternoon | evening, with an optional date), `get_cart`,
`set_cart_line`, `order_cart`, `sync_cart`, `record_order`, `cancel_order`; `save_recipe`; dishes: `set_dish_video`,
`rate_dishes`, `get_dish`. The old plan operations (`plan_week`, `plan_menu`, `set_meal`, `set_dish`, `set_slots`,
`set_house_rules`, `set_family_dishes`, `set_cooking_days`) are gone. The `sync-cart` intent asks the agent to make an
app's own cart match a cart.

**Routines and the gate.** The plan is kept 7 days ahead: `afternoon-reminder` first plans each day from today to six days
ahead that has no meal (cycle.ts `topUp`, no model call when none is missing, never before the setup's first plan exists; once
it does, whether or not the family has answered it, and their first OK then shows those days as the rest of the week).
`weekly-plan` (Sunday 11:00) is a reminder: it fills any empty day of next week the same way and wakes the agent only
to send next week as saved (nothing is sent while the first plan is out and not answered, `setup.ts firstPlanUnanswered`) (cycle.ts `savedMessage`) and, once, the intro, with one question when a festival the family likely keeps is near (the agent judges it
from the people's names and their fasts; always asked, never assumed). A Flock with no model call is told to update. `afternoon-reminder` (15:00) and `evening-reminder` (19:00) check as a dry run whether
there is anything to say and wake the agent only then (the evening one also when an app is connected, for the day's read of
its history); each records the time it really runs at, which the intro names. The woken agent reads the order history first,
calls `get_reminder` (at 19:00 it builds tomorrow's cart: what is due and what the meals ahead need; at 15:00 it is the
plan only), copies the Zepto and Instamart carts to the apps with the connectors (`sync_cart`), calls `get_reminder` again
with the same date (nothing is added twice), then sends the messages the app wrote (`messages`: the plan, then at 19:00
"Tomorrow's cart on <App>: ... Remove any, or say order."), each on its own. An order's clocks are one-off Flock jobs
(`orderJobs.ts`, armed when the order enters the state, cancelled when it moves on, following the orders table on the kit's
change stream; `order-clock`, daily at 9:15, arms them all again): `unpaid:<order>` marks a placed order
nobody paid within 24 hours not paid, and nothing else (no message, nothing back on a cart), and `stuck:<order>` reopens a cart left `ordering` for an hour with
nothing recorded. The gate
(`gate.ts`): nothing runs until one person is saved. On an upgrade, boot copies `household.profile` to
`house.profile_to_structure`; until cleared, the weekly run asks only to structure it, then plan. 2.0's 18 tables stay, unread.

**A cart's life.** One `open` cart per app collects lines, each for a day (`for_date`): at 19:00 what is due tomorrow by
its cycle (source `low`) and what the meals ahead need (`meal`, "for Thursday's breakfast"), and what the family added
(`added`, for tomorrow unless said). A line is kept until it is ordered or taken off: only a meal's need goes once its meal is over
(`meal_date`; `dropExpired`, when a cart is read or built) or when no meal ahead needs it (the 19:00 build), and a line
leaves when the item is bought another way (`boughtElsewhere`: the shop's history, or bought outside). Adding by hand is
"it ran out" (an `out` event: run-out that day, the next purchase restocks whatever its size). Taking off a line the app
put there is "we still have it": a `removed` event moves the item's run-out on one cycle; taking off a hand add undoes it. The family's yes (a reply, or the Order button, which sends "Order my
<App> cart"; with "Order without asking" on, the reminder's yes for the items it is sure about) moves it to `ordering`; the
agent checks out and records it `placed`, then `paid` (only then are its lines purchases, dated by their delivery day,
restarting their items' cycles; a late payment too, and an app order found in the shop's order history counts as paid) or
`not_paid`. A cart not paid for 24 hours, or recorded unpaid, is only marked `not_paid`. `cancelled` is a cart being ordered that went back, or
a placed one let go. Lines added while a cart is `ordering` go to a new open cart of that app. The page sends the lines it
showed (`seen`) with its picks and its order, so a line added after it loaded is neither zeroed nor lost. After the family
edits a cart the app asks the agent, through the `sync-cart` intent, to copy it to the app (once per burst of edits,
SYNC_DEBOUNCE_SEC after the last, one at a time, only for Zepto and Instamart (`CART_COPY`); a Blinkit, BigBasket or Amazon cart is built when the family
orders).

**An item's estimate.** Events are tagged in date order. A purchase is `counted`, or `early_buy` when it came before the
usual cycle (both enter the pattern). It is `one_off` when its amount is under half or over twice the
usual, or its gap from the last restock under half or over twice the usual cycle; a one-off under half the usual amount is a
top-up and does not restart the item; two one-offs in a row in the same direction both count. An answer with days (before 5.6) closes the
cycle it is in (`your_answer`); a `removed` event is `not_counted`, and its day plus one cycle is a run-out floor. An item
never bought with a size is estimated from gaps alone. The pattern is the median of the last 5 sized amounts and cycles; the
run-out is the last restock plus the cycle (scaled when the last amount was not the usual) times the item's wait factor, or
the day the plan's amounts use up what was bought, when sooner. An item can be put on the cart by itself
(`remindable`) with three paid purchases (two cycles) or a stated cycle, a cycle of 30 days or less, not a subscription or
`dont_ask`; it is due for day D (`dueOn`) when not snoozed through D and run-out − 1 ≤ D ≤ run-out + 3. Nothing is asked.

**One cycle per item, for the house.** An item's cycle is how much is bought and how often (`cycleText`: "500 ml every day",
"30 pc about once a week"), the Pantry's line for it. It comes from the purchases of the whole house: more than one person's
agent may give `import_order_history` the orders of that person's own account of an app; purchases dedupe by `order_ref`
and all count for the one item, and `history_synced` is kept per app and per reader (`agent:<id>`), so a reminder's `since`
is the woken agent's own reading. Until the purchases show a cycle, the one the family stated stands in (`set_item
{ usual_amount, unit, every_days }`, or the older `set_regular`). An item goes on tomorrow's cart by itself when it is
due (`dueOn`); there are no groups. There is no list of everyday items: at boot
`moveRegulars` turns an installed copy's `regulars` rows into item cycles, once.

**A sparse meal and the catalog's data.** Each catalog item says how common it is (`tier`: everyday, regular, rare) and
whether a young child eats it (`kids: false` when not); a plan leads with everyday items, never suggests a rare one (the family
names those) or one a young child does not eat at a child's meal. A protein food (egg, paneer, meat: `mainFoods.ts`
cappedFoods) comes on at most 3 days of any 7 unless the family's words have it more often ("usually", "daily"): a plate of it
with no count ("omelets or boiled eggs") asks only those days, its templates' other days go to their other plates, and an item
of it whose week is full comes after one that is not; the score's Variety says so (ingredient_repeat). A meal whose
plates all say how often and leave days free ("dosa every week") gets those days from the meal's everyday dishes of the
family's cuisine (`fillWeek.ts` sparseFillers); a person's goal (more protein, more calories) kept by no meal that day or the
day before gets a side (dal, paneer, curd, chana, raita, egg curry: the one that came least this week, never a food had that
day or the day before nor one whose week is full), every other day at most; a person's difference kept to one meal is said
on that meal's line.

**A dish is known by its name.** A dish's library rows keep its one video (a link the agent found with its own search, or a
reel the family saved: never a file) and how it went, the same on each row of the dish; a dish never planned and not in the
library has no row to keep them on. Every
planned dish reads both by its name (`DishView.video`, `last_time`: a rating from before the meal's day), so a video
attached last week shows this week with no call. A rating is kept only when the family says it (`rate_dishes`): a plan is a
suggestion, and no message asks whether it was cooked. No reminder asks about the dishes (owner, 11 Dec): how a dish went is kept only when the family says it. Last time's note is under the dish on the Week page and in the cook's message (the reminder's text,
the Sunday message), beside the dish's video link.

**Product pictures.** An item's `image` is the shopping app's picture: from an order's item in `import_order_history` (the
newest order's), else the first cart line that had one; only an http(s) link is kept. The Pantry shows it (else a
remembered product's, else the item's first letter), and a cart line without one shows its product's or item's. Never in
a message.

**Deliberately not stored or done.** No stock count: a status is a guess from the item's events. The app never calls a
connector itself: it asks the agent (a wake, or the `sync-cart` intent). The Pantry and the item page never show which app an
item is bought on.
