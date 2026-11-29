# Trip "Yes" → a filled trip app, through the app's own setup (design, not built)

2026-11-29, rev 2. This revision is built on the **setup structure now on origin/stage** (f5ede59ba; Wire/Yogesh 2026-11-27: 7dc416f24, 45264f7e1, d97c7027d). It is not built on the older interview runner on `test/trip-planner-live`. Code was read only.

Owner answers so far:
- Replace Flock's holiday questions with the app's questionnaire.
- Butler passes the known facts.
- Follow Yogesh's structure.

## 1. What changed on stage (Yogesh's structure)

- **The interview runner and engine are gone** (45264f7e1 "Remove the onboarding interview engine"; 7dc416f24 "setup focus replaces the interview runner"). Every setup reply is now a **normal Butler turn**, with its full history, memory and tools. There is no more parse call, Flock-posted lines, prefill or `early` answers.
- **An app declares its setup** in `flock.app.json` (app-contract.ts:55-61 on stage):
  `agentInterface.setup { status, skill, read?, update?, tools? }` and `agentInterface.offer { label, order }`.
  - `status` returns `{ done, focus, act_now? }`. Core wraps `focus` in `<setup-focus app="…">` at the end of Butler's message and never reads inside it. `act_now` lets Butler take a turn with no message from the person.
  - `skill` is the app's published setup skill (`skills/<id>/instructions.md`), preloaded in full while the setup is open.
  - `read` takes `{ transcript }`, and `update` receives the setup chat as `{ chat: [{ id, who, text }] }`.
  - `tools` lists the only app operations Butler gets while the setup is open.
  - The Meal Planner is the working example (marketplace a46b88d): `setup { status, skill: planner-setup, read: apply_setup, update, tools }`, `offer { "Planning the week's meals and groceries", 1 }`.
- **Core keeps a setup alive and nothing more.** There is one `app_setups` row per (person, **app id**). It opens when an app that declares a setup is paired with the person's Butler (app-setup/index.ts:49-70, `openSetupsForPairing`). The keeper wakes Butler once per message and nudges after silence. Butler has the tools `setup_pause`, `setup_resume`, `setup_decline` and `setup_note` (flock-tools/setup.ts:46-111).
- **The boundary rule** (docs/design/onboarding-and-preferences/05-core-app-boundary.md): what a setup means belongs to the app. That covers its questions, what is known, readiness and how to ask. Core names no app (tests/core-names-no-app.test.ts). The doc already says "the calendar and holiday apps get their own `offer` lines".
- **Household facts** are fact lines in `household_facts` (app-setup/household.ts:18-40). Butler writes them with the `household_fact` tool (flock-tools/setup.ts:213), and apps read them with `GET /apps/:appId/household` (routes/app-agent.ts:233).

**What this means for trips:** most of rev 1's Flock list disappears.
- There is no runner to teach about `known`. Butler is the interviewer and already has its memory and the calendar's ops.
- Setup rows are keyed by app id, so each trip copy gets its own setup.
- The questionnaire, the known-vs-confirmed bookkeeping and "ask back, never skip" all live in the Trip Planner.

## 2. Flock's built-in holiday questions (to be replaced)

They live only on the old structure, in `test/trip-planner-live` flock-app/server/src/onboarding-interview/engine/flock-specs.ts:143-152. That is the Flock job "Planning a family holiday" (plan.ts:79, with no app: plan.ts:120-123). The `about` line reads: "Work out the best time and shape for a family holiday. About 5 minutes. School holidays come from the school's own dates. At the end you send two or three dated options, each saying book now or wait and why, and you watch the fares for them."

| Key | Question (verbatim) | Re-ask |
|---|---|---|
| t1 | Who's going, and are any dates already fixed? | Who's coming on the holiday, and do you have dates in mind? |
| t2 | How much leave can each of you take, and around when? | How many days off can the adults get, and in which month? |
| t3 | What are you hoping for this time? Rest, adventure, a city, the beach, the hills, seeing family? | What kind of holiday this time: relaxing, adventure, a city, the beach or the hills? |
| t4 | What budget feels comfortable for everyone, all included? | Roughly how much would you like to spend in all? |
| t5 | Flight, train or drive? And any must-haves, like vegetarian food, a pool, or short travel days for the kids? | How would you like to travel: flight, train or car? Anything you must have? |

On stage these are **already gone**: the engine and the Flock menu (`FLOCK_MENU`) were removed. Replacing them therefore means giving the Trip Planner an `offer { label: "Planning a family holiday" }` and its own setup. Flock needs no change for this.

## 3. The final trip questionnaire (the Trip Planner's, in its setup skill + `status`)

The rule is: ask only what this trip still needs. Every answer goes to the brief (`set_brief`, server/search/brief.ts:14) or the route. An answer that comes from somewhere other than the person's own words is saved as **known** and asked back. It becomes **confirmed** only on their yes or their correction. `status` reports `done` only when every needed item is confirmed or explicitly skipped.

| Key | Saves to | Needed when | Question | Asked back as (known) | Can be known from |
|---|---|---|---|---|---|
| where | `place` | no place yet | Where would you like to go? | "Going to {{heard}}. Right?" | calendar offer (stops), chat |
| when | `start_date`, `end_date` | always | When would you like to go, and for how many nights? | "{{heard}}. Right?" | calendar offer (booking dates), chat |
| who | `travellers.adults`, `children_ages` | always | Who's going? If children are coming, how old are they? | "Going: {{heard}}. Anyone else?" | calendar offer (names on bookings), Butler memory and household facts (people, ages), chat |
| from | `from_place`, `travel_modes` | a journey still unbooked | Where will you leave from, and do you prefer flights or trains? | "From {{heard}}. Right?" | household facts (home city), offer (first leg), chat |
| stay | `stay_kinds`, `stay_budget_per_night` | a stop with no stay booked | What kind of place do you like (hotel, homestay, Airbnb, resort), and about how much a night? | "{{heard}}, like last time?" | Butler memory (past trips), chat |
| fare | `flight_budget_per_person` | an unbooked flight leg | About how much per person for the flights? | "Up to {{heard}} each. Right?" | chat |
| musts | `must_haves`, `must_dos` | always | Anything you must have, like kid-friendly, a pool, breakfast or free cancellation? Anything you want to do there? | "{{heard}}. Anything else?" | Butler memory, chat |
| sites | `stay_sites`, `travel_sites` | something still to book | Which sites do you usually book on? I'll look there first. | "{{heard}}, as usual?" | Butler memory, chat |

The trip's name is never asked: Butler names it, as SOUL.md says today. Passport or visa questions are only asked for a trip abroad (trip-planner-direction).

The asking follows the stage skill style. All the "now" items go in one short message: the asked-back lines first, then the open questions, with a voice-note invite. Butler does not re-ask what is confirmed.

### Booked trip (Christmas in Varkala)

1. Yes in the Family group. Butler calls `trip_offer_answer` yes and installs a new Trip Planner copy (§5 F1). The setup opens on pairing.
2. Butler passes what it knows, in one turn, through the app's setup tools:
   - From `trip_offer_events`: Varkala, 25–30 Dec, the night train out on 25 Dec, PADDLE CULT 26–29 Dec, the train back on 29 Dec.
   - From its memory and household facts: who is in the family, Agastya 6.
   
   These saves are marked known, and the bookings are added with `add_booking`.
3. `status` focus: known items to confirm are where, when and who. `from`, `stay`, `fare` and `sites` are not needed, because everything is booked. `musts` is open.
4. Butler's single message: "Christmas in Varkala is set up: <names>, Agastya (6), night train 25 Dec, PADDLE CULT 26–29 Dec, train back 29 Dec. Is that all right? And anything you'd like to do there?"
5. The family answers "yes, and a backwater trip". That confirms where, when and who, and saves `must_dos`. `status` returns done.

### Fresh trip (Coorg)

1. In the group: "Plan a family trip to Coorg for 3 nights in January, 2 adults and a 6-year-old. From Bengaluru."
2. Butler installs a copy. These are the person's own words, so they are saved as **confirmed**, not known: where = Coorg, when = 3 nights in January (month only), who = 2 adults + 6, from = Bengaluru.
3. `status` focus:
   - Still needed: exact dates, train or car, stay with a budget a night, musts, and sites.
   - Known from memory, so asked back: names, for example "the two of you and Agastya (6)?"
4. Butler's message: "1) Which dates in January? 2) Train or drive? 3) What kind of stay, and about how much a night? 4) Any must-haves? 5) Which sites do you book on?" The person answers, the app saves, and `status` returns done. `act_now` then lets Butler run the first search in the same turn.

## 4. Children's ages: where they live and who can read them

- **Butler's memory (wiki/user facts):** an age lands there if anyone ever said it. Butler reads it on every turn. Under the stage structure Butler runs the setup itself, so its memory is available there.
- **Household facts (`household_facts`, stage app-setup/household.ts):** the old onboarding asked "who lives with you" into `household.people` and `household.children`, and these are kept. On stage, Butler adds any fact with `household_fact`. Apps read all of them through `GET /apps/:appId/household`. An age is there only if it was said and saved.
- **Family members (access users):** name, phone and role only. No age is held there.
- **Plainly:** yes, Butler can know Agastya is 6, from its memory or household facts. Butler passes it as a known `children_ages`, and it is asked back ("Agastya (6)?"). The app can also read household facts itself.
- **Today's "4 adults" error was not missing data.** Butler passed names but never ages, because the Trip Planner had no setup asking for `children_ages`. The questionnaire above makes `who` a needed item.

## 5. What is missing on the stage structure

| # | Missing | Where | Side | Size |
|---|---|---|---|---|
| T1 | Trip Planner declares `agentInterface.setup { status, skill: "trip-setup", read: "apply_setup", update, tools }` and `offer { label: "Planning a family holiday", order: 3 }` | apps/trip-planner/flock.app.json (it has no setup today) | marketplace | small |
| T2 | `status` op: per-item needed / known / confirmed (the table in §3), returns `{ done, focus, act_now }` | apps/trip-planner/server (new) | marketplace | ~½ day |
| T3 | Known vs confirmed on saves: `set_brief` / `set_route` take a `known: true` mark, and a person's yes or correction clears it | trip-planner server/search/brief.ts + route ops | marketplace | small |
| T4 | Setup skill `skills/trip-setup/instructions.md`: the §3 questions, ask-back wording, one grouped message, "known is never closed without their word" | apps/trip-planner | marketplace | small |
| T5 | `apply_setup` (the `read` op) on `{ transcript }`, modelled on planner/server/setup.ts | apps/trip-planner/server | marketplace | ~½ day |
| T6 | Butler SOUL "Trips from the calendar": on Yes, install a copy (not a Flock Assistant plan), pass offer events + memory facts as known, add bookings; same for a trip asked in chat | templates/family-butler/SOUL.md (1.11.4) | marketplace | small |
| F1 | **A new copy per trip from Butler.** `installAppFor` / `ownAppOf` return the person's one copy of a package (stage app-setup/own-app.ts:9-13, 31). Its caller is the member pick (flock-tools/member.ts:149). A trip needs a fresh copy each time without a build plan. Smallest change: a `new_copy` option on that install path | own-app.ts, member.ts (or the tool Butler uses to add an app) | Flock | ~½ day |
| F2 | **The setup runs in the group the Yes came from.** `openSetupsForPairing` opens rows for the person's own chat, unless the app belongs to an onboarding job chat (index.ts:49-58). `runSetupsIn(person, [appId], chatId)` exists (index.ts:74), and group turns are already supported (`setupsInChat`, index.ts:122). The gap is passing the group chat at install | own-app.ts / index.ts | Flock | small |

Rev 1's M3 (one install per package in the runner), M4 (`known` arg + prefill) and M6 (template sections and how-to message) are **dropped**. That code no longer exists on stage.

**Totals:** marketplace about 1 to 1.5 days (Trip Planner 0.5.0 + Butler 1.11.4). Flock about ½ to 1 day.

## 6. Risks

- **The trip work sits on the old structure.** `test/trip-planner-live` and the 35871 instance run the removed runner. This design needs the trip branches (Flock + marketplace `feat/trip-route`) on top of stage first. That carries merge risk in `onboarding-interview/` and the menu, which stage deleted.
- **Known-vs-confirmed lives in the app and Butler's skill.** Core cannot enforce interview-never-skips any more. The Trip Planner's `status` must refuse `done` while any known item is unconfirmed, and needs a test for that.
- **Butler's known facts may be wrong.** That is acceptable, because each is asked back and never closes a question on its own.
- **Group setups.** Setup focus in a group follows "the person whose turn it is" (`knownRequesterOf`). If someone else replies in the group, the focus may not show for that turn. This needs a live check.
- **Install time.** The app exists only after the template install. Butler can say the asked-back line while it installs, using `setup_note` on the pending setup (flock-tools/setup.ts:107).

## 7. Decisions (owner, 2026-11-29)

1. **A new trip app copy per trip, made by Butler** (F1), not through the Flock Assistant plan route.
2. **The setup runs in the Family group where Yes was said** (F2).
3. **Names and ages from memory are asked back on the first trip only.**
   - Once confirmed, Butler keeps them as household facts (`household_fact`).
   - On later trips, values from household facts are passed as confirmed.
   - A value found only in Butler's memory is still asked back.

Earlier, also settled: Butler passes the known facts, and the Trip Planner's questionnaire replaces Flock's holiday questions.

Implementation plan: docs/superpowers/plans/2026-11-29-trip-yes-to-app-interview.md.

## 8. Owner decisions (as proposed, now settled in §7)

1. **Fresh copy per trip (F1):** use a `new_copy` option on Butler's install, or keep making trip apps through the Flock Assistant plan (slow, can stall). Recommend `new_copy`.
2. **Where a calendar-offer setup runs (F2):** in the Family group where they said Yes, or in the person's own chat. Recommend the group, because the trip is the family's. It also keeps whatsapp-group-relay-plain: the replies stay where they were asked.
3. **"Known from memory" for names and ages:** ask them back each trip ("Agastya (6)?"), or treat household facts as confirmed once confirmed before. Recommend asking back on the first trip only. Facts the family already confirmed in a setup count as confirmed after that, so they are not asked every trip.
