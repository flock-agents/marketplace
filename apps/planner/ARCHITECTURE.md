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
model call, saved as read: no second check call, owner 11 Dec), plan, score, revise, reply; the model judges meaning, code only stores. The read answers `plan_ok` (the plan accepted, also
with a question beside it or "for now"; sets `setup.settledAt`) and `plan_range` (days the family asks to have planned, filled
where nothing is planned, in the turn's one message). A node upsert that brings only `said` or `about` is stored but changes
no plan (`edits.ts changesAnything`). Revise may rewrite a shown meal only when it was asked, or a need this message saved or
changed (`changedNeeds`, by content) breaks there. The reply sees `questionsAsked` (the questions already sent, kept in
`setup.questions` once sent) and never asks again. The setup status returns `usable` (first plan accepted) and, from then,
`share_with` (adults in the tree, spouse first) for Flock's share offer with `family.shareReason`. Before the first plan the
status asks only the one meals question (`setup.ts mealsAsk`, what to find out) and "anything special?", with the planner's own
follow-ups and a child's name (5.6.1-beta.6: who cooks, who eats where, the children's food and box and the
grocery apps are no longer asked; what the family says about them is still read). No setup question is asked more than
`MAX_ASKS` (2) times: `routes.ts statusNow` marks when each was put (`setup.asks[id].since`), `cycle.ts countAsks` counts a
family reply after it when the read says it was asked (a failed read counts nothing: its lines come again, and its answer hands out
no question) and `capAsks` closes one asked twice that the read did not answer.
A handed-out question ("anything special?", the planner's own, a child's name, the review, the grocery question and the
connect offer) closes only on a reply that answers it (owner, 19 Dec): the read's `answers_ask` (`read.ts`; a bare "no",
"nothing special", "ok" or "skip" is an answer) or feedback on the plan (`cycle.ts answersAsk`). A reply wholly about something
else ("can you plan my son's birthday party?", a bill reminder) leaves every handed-out question open and owed, and so does a reply
to something the assistant asked in its place (`asked`, below; `closeHandedOut`).
After the first plan (`setup.ts groceryStep`, 5.6.1-beta.6) the grocery question (`grocery.ts GROCERY_QUESTION`) is asked once,
in the agent's words: it is in the focus (`setupFocus.ts GROCERY_DUE`) once they said OK to the plan or a change was made to it
(`cycle.ts` marks `firstPlan.changed`); with that change shown, whether the plan looks right now is
asked first and this goes with the next answer; and, when it was not asked by then or the plan had no reply at all (owner, 18 Dec: "it was
supposed to go on the 9 am reminder"), it is the open question of a morning message after the day the plan went (`setup.ts
groceryMorningDue`, `questions.ts dueQuestion`), with the week's page beside it; on a morning with nothing else it is the only
fact, so the routine still wakes the agent.
Given, it is not yet asked: `question_asked` keeps it as asked (`grocery.askedAt`) and hands it out (`apps`,
`connectLater`), so it never depends on the words the agent used; until then it is given again. A family line that names a known app
before that answers it (`routes.ts answeredByNaming`). The agent passes a reply to `tell` with the question as its own line first.
Either way, once asked a reply that answers it closes it (and the home's connect offer with it; a reply about something
else entirely leaves it open); with none nothing more is said, ever (no
nudge, and no morning connect question: `reminderAsks.ts connectQuestionDue` also waits while the question may still come,
`setup.ts groceryToCome`).
**The 3-day plan is the setup-complete step** (owner, 17 Dec; restated 18 Dec after a live run where Flock held every tip for
hours because setup still read open): **setup is done the moment the first plan went.** From `setup.firstPlan` on, the
status's stage is `done` (`setup.ts afterFirstPlan`), so the status's (and every tell answer's) `done` field, the one "setup
closed" signal for Flock (`setupFocus.ts`: `done = stage === "done"`), is true at the first status or tell after the plan,
and `routes.ts statusNow` stores `setup.doneAt` then (with `toldAt: null`); it never depends on their reply. Nothing is asked
as setup (no confirm of the planner's own questions, no `plan_rest`) and the focus never says setup is unfinished: the step
is `after_plan` (`setupFocus.ts AFTER_PLAN_FOCUS`: an answer to the plan goes to `planner_tell`, anything else is ordinary
chat), or the grocery question / connect offer when one is due. Everything after the plan is an ordinary follow-up in a
finished home, gated on its own facts, not on `doneAt`: an OK plans the rest of the week (`cycle.ts restOfSetupWeek`) and a
change shows the first plan again while its week runs (`firstPlanOpen`: no OK yet, not told yet, week not over);
`firstPlanUnanswered` is no OK, no feedback, not told yet, week not over; the grocery question as above; the home's connect offer once they answered the plan; a read's own question goes as the
tell's `confirm`. **How it goes from here is told once** (`HOW_IT_WORKS_NEXT`; with no grocery app connected
`HOW_IT_WORKS_NO_SHOP`, no cart and no ordering), in the person's own turn: the answer that closes the grocery question or the
home's connect offer (`apps` / `connectLater` closed after it went), or their answer to the plan when nothing is left to send
(no grocery question due or waiting, no connect offer). That status carries `tellsHow`, and `statusNow` keeps it as
`setup.toldAt`; from then on the focus says `SETUP_DONE_TOLD`, the grocery question never comes and an OK or a change is
an ordinary plan change (`setupTold`). With no
reply ever, they are never told. A home closed by an earlier build (`doneAt` kept, no `toldAt`) reads as told: nothing more
is asked. A home mid-way from an earlier build (first plan sent, no `doneAt`) simply reads done at its next status; nothing
is migrated. Restarting the setup clears `doneAt` and `toldAt`. Nothing is pushed by setup itself: Flock reads the status.
Naming apps is the yes; the main app is the
first named (`set_shopping_apps` needs no `main`) and, once orders are read, the one ordered from most (`refill.ts afterRead`).
**Every answer is facts** (owner, 19 Dec after the first plan; owner, 21 Dec everywhere: "Apps should not force a content
ever"). tell's `answer()` (`cycle.message`), `update_plan` and `plan`, the setup's first plan and a quick plan among them,
answer `facts` (`cycle.ts PlanFacts`: `changed` the meals it changed, `meals` a new plan's meals, the meals a question is about
or the days ahead, each `{ date, day, meal, dishes }` from `render.ts mealFacts`; `rules` numbered; `notes` short facts like
`restPlanned` "The rest of the week is planned: Saturday to Tuesday." or `PLAN_FITS`; `failed`; `sources` for "why is that a
rule"; `week_link`; `open_questions`) with one instruction, `facts_say` (`routes.ts FACTS_SAY`, ending in `shareRule.ts`
`SHARE_RULE`): the agent decides whether, what and how. No answer has `message` or `post_message`. `kept` goes with the facts
(`KEPT_SAY`: in the same reply). tell's `next` for an owed plan update is `UPDATE_PLAN_NEXT` (call update_plan in this turn, then
answer from its facts). The reply-writer call (`reply.ts`) is made only where its `question` is wanted, the change path and the
ranges tell and `plan` make after the first plan (a clash of their own rules, asked as `confirm`), its words never sent (a
confirm's reason goes as a note).
**What the planner wants to know** is given as what to find out, why and what to do with the answer; the words are the agent's.
The setup's questions are in the focus (`setupFocus.ts`, `setupQuestions.ts WHY`), kept as `handedOut` with `handedAsk`. The read
is given each one with what it was to find out and answers `asked`: the ids a line of the assistant's just before their words asks,
in any words. Only those, and the ones it lists in `answered` because the new lines are the answer, close on a reply (`cycle.ts
closeHandedOut`) or count (`countAsks`, `MAX_ASKS`, `capAsks`); one it does not name stays open and is given again. No words are
compared in code.
"Anything special?" (allergies) still open once a plan was made (they paused the questions, or an earlier version made the first plan with it open), `tell` hands
it to the agent in an answer that asks nothing else (`setup.ts lateSpecial`, `routes.ts answer`), twice in all
(`asks.special.late`, counted as it is handed out: a finished home's lines may carry no time), then their next line closes it.
Never on a status read, in the morning message, on a day that message asked a question of the planner's own, or when a hard limit
other than a diet is saved (`limitSaved`). Worked out from the stored setup, so homes in that state get it with no upgrade.
A change to the plan made in tell (the first plan is still open) that the model could not make is kept as owed (`cycle.ts owe`,
`owed.ts`) and made before their next message is answered. Days with no meal of theirs to plan answer `ok: false`, reason
`nothing_to_plan`, with that as a note: never a first plan that was sent.
Whether the first plan looks right (`setup.ts FIRST_PLAN_QUESTION`) and whether to go on with the setup questions after a quick
plan (`SETUP_OFFER_QUESTION`) go with the plan as its `open_questions`; `cycle.ts keepAsGiven` keeps the plan and what was to be
found out in the read's chat, so a plain "OK" is read as the reply to it however the agent worded it. One question at a time:
an answer that carries an open question or a `confirm` leaves the grocery or connect question for the next answer
(`StatusInput.asking`). An adult's own account question is given in their focus with the id `own_account:<person>` until
`question_asked` or the read of their reply (`questions.ts`), on two days at most.

**People with no name of their own** (`names.ts`, owner 17 Dec). A person node whose name is only a spouse or child word or
description ("Husband", "my little one", "the toddler") or its own id, or a group named "kids", is said to the family as the
owner says them, lower case mid-sentence: "your husband", "your wife", "your spouse", "your son", "your daughter", "your little
one", "the kids" (`chatName`), with a capital only at the start of a line or in the Week page's people list. Every family-facing
renderer goes through it: `render.ts` (mealText, dishesFor, notesFor, so the plan facts and the Week page), `meals.ts` (people),
`keep.ts` (savedRules, recapText; savedLine, groupSaved and `shapes.ts sayShape` word the "Saved: ..." lines, which since
owner 18 Dec never go to chat: `cycle.ts SAVED_LINE`; they become plain facts, `keep.ts keptFacts`, in the answer's `kept` { facts, plan } with `routes.ts KEPT_SAY`, and the Butler acknowledges them in its own words; with update_plan owed the facts wait in `cycle.ts keptOwed` and go with its answer; before the first plan nothing is noted); a need's stored words with the placeholder are
said the same way (`sayPeople`). Parent and sibling words ("Dad", "Appa", "Nani") stay as names. The model's own view keeps the
saved name (`context.ts nameOf`, `plan.ts rulesSection`). The words are the owner's: a member who writes is named by
Flock before the read (`edits.ts nameSpeakers`), so a message to the Family group says "your husband" only of someone who has
never written. **A name that arrives renames in place**: the read upserts the saved node by its id with the name (READ_SYSTEM);
code backs it (`edits.ts resolvePeople`): a new person with a real name under a relation id the tree lacks, matching no saved
person (`findPerson`), is the one saved person still known only by a placeholder of that kin (`unnamedOfKin`: the one of exactly
that word, else the only one of that kin with a compatible sex; spouse words husband / wife / spouse / partner, child words son /
daughter / toddler / baby / kid / child / little one), and takes that id; two or more, or none: a new node, never a guess (the
child-name question asks). On a rename (`applyTree`, and `nameSpeakers`) every node's need texts and about lines that name the
person by the placeholder take the name (`renamedLines`); the family's quotes (`said`) and the setup chat transcript are never
rewritten.
**Prep ahead** (`core/prep.ts`, `core/prepBook.ts`, owner 11 and 17 Dec). Each kind's default and lead are fixed (`PREP_RULES`);
the family's habit per prep item is a JSON list on the house row (`house.prep_habits`). The evening prep message (19:00,
`reminder.ts tonightPrep`) is tonight's home prep only, only on a day with some, one entry per piece of work (`prepTonight`: "soak the rajma for tomorrow's lunch"). Setup asks no prep question (owner, 18 Dec: an unknown habit is
assumed "home", and `prep_assumed` and the orders settle it). While an asked kind (batter, sprouts) in it, or in Sunday's
prep (`cycle.ts weekFacts`), has no habit from any source, the facts say so every time (`assumedKinds`, `prep_assumed`), and
the agent decides whether to ask. Habits are heard by the read in any chat, setup's included; what the family says is kept
with `from` "chat" ("reminder" and "sunday" are on rows from before 5.6.3-beta.2, when the app wrote those messages and could
tell a reply by its text), and the reminder routine tells the agent to send a reply about the prep to tell with its own line first. A habit
is also **inferred, silently**: `prepBook.ts inferPrepHabit` with `boughtPrepHabit` (batter of idli / dosa / uttapam / appam /
dhokla, sprouts or sprouted, marinated chicken / mutton / fish / prawn / paneer / lamb / pork / beef, canned / tinned / boiled /
cooked / ready-to-cook / in-brine chole / chana / chickpeas / rajma / kidney beans / lobia as a soak of that legume; curd, dry
legumes and Brussels sprouts never) from an order read (`items.ts` history import, each line's item and product: `from:
"orders"`, `at` the order's day) and from a line they put on the cart (`cartRoutes.ts /api/carts/line`, qty > 0, source `added`
only: `from: "request"`). Precedence (`withHabit`, `habitFor`): what the family said wins whenever said; an inferred habit never
replaces a said one of the same kind and item, a said one replaces an inferred one; among inferred ones the newest wins; in
`habitFor` said item, said kind, inferred item, inferred kind, in that order. An inferred habit counts as answered for the line.
**Refill reminders** (`refill.ts`) are off until a yes: when a shop's read ends with something to show (`items.ts boughtList`),
the question is due, and the scheduled morning message has it as its open question until it was asked, once per home (`questions.ts`; `get_reminder` with no `date` is only a look: it shows no question, so with the message turned off it is never asked). Its `why` names what
the home buys regularly; the answer is `set_refill_reminders`. Off, nothing due by its cycle goes on a cart (`reminder.ts
fillTomorrow`), or shows as Due (`estimate.ts pantryStatus`), and Order without asking leaves such lines out; plan lines and ordering on demand work
either way. Homes connected before 5.6.1 are set on by the upgrade (`upgrades.ts refillKept`).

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
`dishBook.ts` each dish's video and how it went, by its name across weeks, on its library rows; `dailyFacts.ts` the shape of the daily message's facts and what each is for; `core/shareRule.ts` the one rule on sharing facts (the agent decides whether, what and how; a day shared is shared whole); `messages.ts` the Week page's link and what a recipe's link says; `dates.ts` local dates; `gate.ts` the family gate and the 2.0 profile; `score/` the meal plan score (design 07: the factor catalog, the gates, the four scores, each meal's prep window, the household's score profile and its change log in the private `score_profile` and `score_log` tables; make_plan scores the variety's first few templates of each meal and keeps the best valid one, and flags a meal none makes work; `GET /api/plan/score?from&to` for tests and the harness, never shown to the family; `score/plates.ts` each meal's complete plate, learned per meal and per person who differs, kept in the score profile's `plates` and checked by the full-plate gate); `mainFoods.ts` a dish's main foods (no potato twice in a day); `notes.ts` the plan's standing notes, one "All week" line per person or group;
`judge/` the model's judgements of a plan (round 17): `mealChoice.ts` the range's meals chosen by the model in one request from candidates code prepares (all passing the hard rules, never a dish type; a meal re-planned by a change shown as it was), checked (only listed dishes, everyone fed, no dish twice, the week's new dishes, how often a judged dish comes): a meal not right asked again once, alone, with why, an extra new dish asked again alone with the meal's other dishes kept; `notes.ts` whether a person's note is shown on the plan; `requirements.ts` the family's checklist read by the model from what is saved (kept by its exact input); `score/sections.ts` the plan's four score sections in one request (each person's plate: complete, its dishes going together, their needs and requirements; each cooking session's effort; the whole plan's variety; each requirement met), kept by their exact inputs and combined by the score with the household's weights, a formula only where no answer came (never a failure); `modelTiers.ts` the one table of each call's tier; `routines/` the four routines; `orderJobs.ts` an order's unpaid and stuck jobs; `testkit.ts` boots the app for tests. Pages (`src/pages/`): `WeekPage` + `DishPanel`;
`ShoppingPage` with `CartPanel` (one cart per app) and `OrdersList`; `PantryPage` and `ItemPage` (Snooze, "Don't ask about
this" and "Comes on subscription" with an optional who-delivers-it: a subscription is a pantry item's setting, shown as
"Subscription · the milkman" and never in a cart or asked about; no separate list); `RecipesPage`;
`FamilyPage` (people and the cook, edited in place; the slots and the food rules, shown). The app has no Settings page of its own: the
main app, the fallback and Order without asking are manifest settings (group "How we order"), shown on the Settings tab
Flock's AppShell adds for the owner; `Thumb.tsx` (a product's picture, a dish's play button); `shared.ts` and `format.ts`.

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
`remember_product`; the daily messages and carts: `get_reminder` (morning | prep, with an optional date; an old `evening` is the morning
one), `set_reminder_time` (time, which: morning (default) | prep, the prep only 17:00 to 22:00), `question_asked` (id), `get_cart`,
`set_cart_line`, `order_cart`, `sync_cart`, `record_order`, `cancel_order`; `save_recipe`; dishes: `set_dish_video`,
`rate_dishes`, `get_dish`. The old plan operations (`plan_week`, `plan_menu`, `set_meal`, `set_dish`, `set_slots`,
`set_house_rules`, `set_family_dishes`, `set_cooking_days`) are gone. The `sync-cart` intent asks the agent to make an
app's own cart match a cart.

**Routines and the gate.** Two daily messages (owner, 18 Dec; the 15:00 "Tonight's dinner" message is gone). The
morning message (`evening-reminder`, 9:00, any time of day; the old evening reminder's id kept so Flock moves an installed
home's row, below) first keeps the plan 7 days ahead: it plans each day from today to six days ahead that has no meal
(cycle.ts `topUp`, no model call when none is missing, never before the setup's first plan exists; once it does, whether or
not the family has answered it, and their first OK then shows those days as the rest of the week). It is tomorrow's plan,
then tomorrow's cart: what is due and what the meals ahead need (`fillTomorrow`), so the family has the day to order;
"Order without asking" orders then. The evening prep message (`evening-prep`, 19:00, only 17:00 to 22:00) is tonight's prep
only, and nothing on a day without prep. Both at the same time (`reminder.ts dailyTimes`: `house.morning_time` ==
`house.prep_time`) are one message, the morning one with the prep after the plan; the prep one is then empty. Each run
records the time it really runs at; `set_reminder_time` sets either one on Flock (`platform.routines.setDailyTime`) and on
the house. An upgraded home gets the change once among its notes (`moved_note`), and the
planner's own question comes only in the scheduled message (`get_reminder` with the wake's `date`).
**The planner's own questions** (`questions.ts`) are one place: `dueQuestion` gives a morning at most one, the most useful first
(the groceries after a first plan with no reply, refill reminders, the spouse's own account; and, only beside other facts, the
connect offer, then the message's time), so a plain yes has one thing to answer. Being given is not being asked: the agent says
so with `question_asked { id }` (refused for a question it was not given; ok and nothing kept for one closed already), or the read of their reply lists the question as answered
(`waitingQuestions` are among the read's open questions; `answerQuestions` closes one only while it waits, and the spouse's only
on the spouse's own line), marked or not. Until then only the mornings
it was given are kept (`setup.given`) and it comes again, on `setup.ts MAX_ASKS` mornings at most; then it is let go
(`givenOut`) and the next one comes, so an unmarked question never holds back the others or keeps waking the agent. The limit is on the
mornings only: after an OK to the first plan the grocery question is in the focus of every tell until it is marked as asked or
answered, or the connect question was asked (`grocery.reofferedAt`: it asks for the same thing, so their no ends both).
**Writes during a read:** `cycle.ts message` loads the home again once the model has read the lines and puts only the read's changes on
top; short writes (`question_asked`, `set_refill_reminders`, a status read's marks, a joiner's answer) never wait for it.
`weekly-plan` (Sunday 11:00) fills any empty day of next week the same way and wakes the agent with next week as facts
(nothing is sent while the first plan is out and not answered, `setup.ts firstPlanUnanswered`) (cycle.ts `weekFacts`: every meal and dish, the home prep, the Week page; the days with none named; for a wake's size the observances are cut first, then whole days, named as on the Week page), and points out a festival the family likely keeps (the agent judges it
from the people's names and their fasts; always asked, never assumed). A Flock with no model call is told to update. The two
daily messages check as a dry run whether there is anything to say and wake the agent only then (the morning one also when
an app is connected, for the day's read of its history). The woken agent calls `get_reminder`, copies the Zepto and
Instamart carts to the apps with the connectors (`sync_cart`), calls `get_reminder` again with the same date (nothing is
added twice), then decides whether, what and how to tell the family from its `facts`, as `facts_say` says. **The app never
writes these messages** (owner, 21 Dec: "Apps should not force a content ever. The app or routine informs the agent and the
agent should decide what/how to share something (if at all)"): no `message`, `messages` or `said`, nothing posted by the app
itself (`chat.say` is not asked for), and no check of what the agent sends. The facts hide nothing the chat's list leaves out to
read shorter (`render.ts mealFacts`: each meal's own full dishes, whatever a box holds; a cart's lines for a later day), carry
dates and never a relative day (a wake can come after midnight), and give prices as rounded estimates, null where only the
checkout knows them (`dailyFacts.ts`).
**The two messages' upgrade** (`upgrades.ts twoDailyMessages`, data 5.6.1.1). Flock does the routines on the update
(`app-routine-reconcile.ts`): the `afternoon-reminder` row goes (no longer declared); the `evening-reminder` row moves from
19:00 to the newly declared 9:00 while its cron is still the declared one, and keeps a time the family set; `evening-prep`
is made at 19:00 and started by the app (`starts.ts`). The upgrade sets the house's times by the same rule from the old
reminder's last time (`evening_time`); a chosen time inside 17:00 to 22:00 puts the prep there too (`prep_time_wanted`,
asked of Flock by the prep routine's first run, which then says nothing). A home whose old messages ran, and whose morning
message is before noon, gets that change once among its facts' `notes` (`MOVED_NOTE`). A Flock row keeps its old name ("Evening reminder") and description: Flock syncs only the cron.
An order's clocks are one-off Flock jobs
(`orderJobs.ts`, armed when the order enters the state, cancelled when it moves on, following the orders table on the kit's
change stream; `order-clock`, daily at 9:15, arms them all again): `unpaid:<order>` marks a placed order
nobody paid within 24 hours not paid, and nothing else (no message, nothing back on a cart), and `stuck:<order>` reopens a cart left `ordering` for an hour with
nothing recorded. The gate
(`gate.ts`): nothing runs until one person is saved. On an upgrade, boot copies `household.profile` to
`house.profile_to_structure`; until cleared, the weekly run asks only to structure it, then plan. 2.0's 18 tables stay, unread.

**A cart's life.** One `open` cart per app collects lines, each for a day (`for_date`): in the morning message what is due tomorrow by
its cycle (source `low`) and what the meals ahead need (`meal`, "for Thursday's breakfast"), and what the family added
(`added`, for tomorrow unless said). A line is kept until it is ordered or taken off: only a meal's need goes once its meal is over
(`meal_date`; `dropExpired`, when a cart is read or built) or when no meal ahead needs it (the morning build), and a line
leaves when the item is bought another way (`boughtElsewhere`: the shop's history, or bought outside). Adding by hand is
"it ran out" (an `out` event: run-out that day, the next purchase restocks whatever its size). Taking off a line the app
put there is "we still have it": a `removed` event moves the item's run-out on one cycle; taking off a hand add undoes it. The family's yes (a reply, or the Order button, which sends "Order my
<App> cart"; with "Order without asking" on, the morning message's yes for the items it is sure about) moves it to `ordering`; the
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
