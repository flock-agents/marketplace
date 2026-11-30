# Trip "Yes" → filled trip app Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A family's Yes to a Family Calendar trip offer, or a trip asked for in chat, gets them a new Trip Planner copy at once. Its setup runs in the Family group and asks back what is known and asks only what is missing. The app is filled, with no Flock Assistant plan.

**Architecture:** Use Flock's stage setup structure (app_setups + the setup-focus block). The app owns its setup: the Trip Planner declares `agentInterface.setup` + `offer`. Its `status` op returns `{ done, focus, act_now }` from per-item known/confirmed state, and it refuses `done` while a needed item is unconfirmed. Butler installs a fresh copy per trip (new Flock option) whose setup runs in the group the Yes came from (new Flock option). Butler passes known facts by calling the app's ops with a `known` mark.

**Tech Stack:** Bun + TypeScript (Flock server, marketplace app servers), zod op schemas, SQLite app tables, published skill markdown.

**Spec:** ~/Developer/mp-trip-search/docs/superpowers/specs/2026-11-29-trip-yes-to-app-interview-design.md (rev 2, §7 decisions).

## Global Constraints

- **Build on the trip work.** Flock: `feat/trip-yes-to-app`, started from `test/trip-planner-live` with origin/stage merged in. Marketplace: `feat/trip-route` with origin/stage merged in. Nothing is merged into stage, and no PR is opened, until the owner has tested both paths (a new booking becomes a trip; the existing Hyderabad and Varkala bookings carry over) and says so.
- **Never run Flock's full server or client suites.** Run named test files only, each with a private tmux dir: `TMUX_TMPDIR=$(mktemp -d) bun test <file>`.
- Marketplace app tests: run named files in the app dir (`cd apps/<app> && bun test <file>`); the full suite of one app is OK.
- **No push and no PR until the owner has tested.** Commits are local only.
- **Never wipe an instance** (no deleting FLOCK_HOME, app dbs or chats). Back up before redeploying packages. Ask before restarting 35850. Check for live chats before restarting any instance.
- Commit with `git -C <worktree>`, staging named files only (never `-a`). Verify that the commit landed on the intended branch.
- Core names no app and no domain word: `tests/core-names-no-app.test.ts` must stay green on any Flock change in `app-setup/` or `flock-tools/`.
- Keep rules as stated by the owner: no extra behaviour rules.
- WhatsApp group messages stay plain: no links and no "open the app".
- Trip Planner 0.5.0 (with Task 4b). Butler template 1.11.4. Family Calendar unchanged (3.2.2).
- Commit trailer:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01NCTPzEnawsDCbhu5dncgLB`

## Review Focus

1. **Someone other than the Yes-sayer answers in the group.** Setup focus follows `knownRequesterOf`, so a reply from another member must still confirm or save items and must not stall the setup. Pinned in Task 2.
2. **Two trips at once.** A second Yes while the first trip's setup is open must make a second copy with its own setup row, and must never write into the first trip. Pinned in Task 1.
3. **"Yes" that confirms only some of a grouped message** ("yes, but Mum isn't coming"). The correction replaces `who`, and the other known items are confirmed. Pinned in Task 4.
4. **A known item the family never answers.** `status.done` stays false and the keeper nudges, and the item is never auto-confirmed after nudges. Pinned in Task 3.
5. **A booked trip where every stay and leg is booked.** `from`, `stay`, `fare` and `sites` are not needed, and nothing asks them. Pinned in Task 3.

---

### Task 0: Bring stage's setup structure into the trip work

The trip work is the base. Stage comes INTO it; nothing goes to stage. No merge to stage and no PR until the owner has tested both paths (Task 7) and says so.

**Files:** Flock: new worktree `~/Developer/flock-trip-stage`, branch `feat/trip-yes-to-app` **started from `test/trip-planner-live`** (today's tree as tested on 35871). Marketplace: `~/Developer/mp-trip-search` branch `feat/trip-route`.

- [ ] **Step 1:** `git -C ~/Developer/flock fetch origin stage`, then `git -C ~/Developer/flock worktree add ~/Developer/flock-trip-stage -b feat/trip-yes-to-app test/trip-planner-live`. Mirror `.env` from flock-app/.env.
- [ ] **Step 2:** `git -C ~/Developer/flock-trip-stage merge origin/stage`. Where stage removed or rewrote a file our commits touch, keep stage's structure and port our change into it by hand; list each such file in the report. The old interview runner and engine stay removed (stage removed them). Prompt-variant hashes (e329ea2db): re-run `tests/prompt-variant*.test.ts` after the merge and update the hashes only if they fail.
- [ ] **Step 3:** Check the trip work survived: every commit in `git log origin/stage..test/trip-planner-live` is reachable from the new branch, and its change is still in the tree (spot-check: Route/DayPlan blocks, booked travel events + cancellations, routine catch-up and app chat, chat names, waiting-on-you heads-up, Butler SOUL sections, Try again reinstalls, the asking agent hears the app is live).
- [ ] **Step 4:** Run the named tests those commits added or changed (`git show --name-only`, files under `flock-app/server/tests/` and client tests), each with `TMUX_TMPDIR=$(mktemp -d)`. Also `tests/core-names-no-app.test.ts` and `tests/app-install.test.ts`. Expected: pass, or failures identical on a clean origin/stage worktree.
- [ ] **Step 5:** Typecheck: `cd flock-app/server && bunx tsc --noEmit`. Expected: no new errors versus origin/stage.
- [ ] **Step 6:** Marketplace: `git -C ~/Developer/mp-trip-search fetch origin`, then `git -C ~/Developer/mp-trip-search merge origin/stage` on feat/trip-route. Conflicts are expected only in `apps/family-calendar/{CHANGELOG.md,catalog.json,flock.app.json,flock.marketplace.json}`, `catalog.json`, `templates/family-butler/{CHANGELOG.md,flock.template.json,tests/template.test.ts}`: keep both CHANGELOG entries, keep the higher versions (family-calendar 3.2.2, Butler 1.11.3, trip-planner 0.4.3), keep stage's new manifest keys alongside ours. Task-31 commits must survive: a4c59d8, 713d3fb, 50a277b, 7187021, 5d145c5. Then `bun test` in `apps/trip-planner`, `apps/family-calendar`, `templates/family-butler`. Expected: all pass (620/0, 191/0, 44/0 or stage's new counts).
- [ ] **Step 7:** Commit both merges. Write the outcome into `.superpowers/sdd/2026-11-29-trip-yes-to-app/task-0-report.md`.

---

### Task 1 (Flock F1): Butler installs a new copy of a package per trip

**Files:**
- Modify: `flock-app/server/src/app-setup/own-app.ts` (`installAppFor`, ~line 31)
- Modify: `flock-app/server/src/model-runtime/flock-tools/member.ts` (`member_choose_help`, ~lines 89-150)
- Test: `flock-app/server/tests/app-setup-new-copy.test.ts` (new)

**Interfaces:**
- Produces: `installAppFor(personId: string, pkg: string, opts?: { newCopy?: boolean; name?: string; chatId?: string }): string | null`. With `newCopy` it skips `installingFor` and `ownAppOf`, and passes `name` to `installApp` (a second copy gets its own name, per 6e0755d7b).
- Produces: `member_choose_help` gains params `new_copy?: boolean` and `name?: string`. When `new_copy` is true and the offer exists, it installs a fresh copy (named `name`) and skips `heldBy`, `groupAppOfPackage`, `ownAppOf`, `shareHeldCopy` and the welcome marks. The tool description says: "new_copy: for an app made once per thing, like a trip: always a new copy, named by `name`."
- Core names no app: the option is generic, and no "trip" word appears in core.

- [ ] **Step 1:** Write a failing test that uses a neutral fake package `fake-per-thing` with `agentInterface.setup` + `offer`. Call `installAppFor(p, pkg, { newCopy: true, name: "A" })` twice, with installApp faked to succeed. Expect two different app ids, names "A" and "B", and two `app_setups` rows. Without `newCopy`, the second call returns the pending id of the first (today's behaviour).
- [ ] **Step 2:** Run `TMUX_TMPDIR=$(mktemp -d) bun test tests/app-setup-new-copy.test.ts`. Expected: FAIL (no opts).
- [ ] **Step 3:** Implement `opts` in `installAppFor` and the `new_copy` branch in `member_choose_help`.
- [ ] **Step 4:** Re-run that test, then `tests/core-names-no-app.test.ts` and any existing member tool test (`git grep -l member_choose_help flock-app/server/tests`). Expected: PASS.
- [ ] **Step 5:** Commit: "feat(app-setup): an app made once per thing gets a new copy each time".

### Task 2 (Flock F2): the new copy's setup runs in the chat that asked

**Files:**
- Modify: `flock-app/server/src/app-setup/own-app.ts` (`installAppFor` `.then`: wake)
- Modify: `flock-app/server/src/model-runtime/flock-tools/member.ts` (pass `caller.sessionId` as `chatId` when `new_copy`)
- Test: `flock-app/server/tests/app-setup-new-copy.test.ts` (extend)

**Interfaces:**
- Consumes: `runSetupsIn(personId, appIds, chatId)` (app-setup/index.ts:74) and `setupsInChat` (index.ts:122).
- Produces: with `opts.chatId`, a successful install calls `runSetupsIn(personId, [appId], chatId)`. The row's chat becomes that group, so there is one row and one chat. The ready wake (`[Flock] The <name> is ready. Go on with its setup now, as your setup-focus block says.`) goes to `chatId`, not the person's own chat.

- [ ] **Step 1:** Write a failing test. With a fake group session `g1`, call `installAppFor(p, pkg, { newCopy: true, name: "A", chatId: "g1" })`. Expect: the row's `chatId` is `"g1"`; `focusedSetups(p, "g1")` includes it; `focusedSetups(p, null)` does not; the wake is sent to `g1`.
- [ ] **Step 2:** Write a failing test for Review Focus 1. In `g1`, a turn whose requester is a second member `q` must still show the focus block when `q` is in the family and the row's chat is `g1`. If `setupsInChat` keys only on the requester, extend `groupPersonOf` so that a group chat with a setup row in it resolves to that row's person (`setupsInChatId(sessionId)`).
- [ ] **Step 3:** Run both. Expected: FAIL.
- [ ] **Step 4:** Implement, then re-run them plus `tests/core-names-no-app.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit: "feat(app-setup): a new copy's setup runs in the chat that asked for it".

### Task 2b (Flock): a changed Butler template section reaches an edited Butler

Today the upgrade (`flock-app/server/src/family/butler-template-upgrade.ts`, `NEW_SOUL_SECTIONS`) only adds a section a Butler's SOUL is missing, so a changed "Trips from the calendar" never reaches a Butler whose SOUL was edited (35871 needed a hand patch).

**Files:** `butler-template-upgrade.ts`; tests `tests/family-butler-template-upgrade.test.ts`, `tests/family-butler-template-upgrade-apps.test.ts`.

**Rule:** for each listed section, when the installed SOUL has the section and its text differs from the template's, replace that section's text (heading to the next `## ` heading) with the template's. Text outside the listed sections is never touched, so the person's own edits elsewhere are kept. Back up the old SOUL beside it (`SOUL.md.bak-<version>`) before writing.

- [ ] **Step 1:** Failing tests: (a) an edited SOUL (a custom paragraph under another heading) with an old "Trips from the calendar" → after upgrade the trips section equals the template's and the custom paragraph is unchanged; (b) a SOUL with the current section → untouched, no backup written; (c) a missing section is still added (today's behaviour).
- [ ] **Step 2:** Run with `TMUX_TMPDIR=$(mktemp -d) bun test tests/family-butler-template-upgrade.test.ts`. Expected: FAIL on (a).
- [ ] **Step 3:** Implement. **Step 4:** Re-run both test files. Expected: PASS.
- [ ] **Step 5:** Commit: "fix(butler upgrade): a changed template section replaces the old one, edits elsewhere kept".

### Task 3 (marketplace): Trip Planner setup state + `status`

**Files:**
- Create: `apps/trip-planner/server/setup/items.ts` (needed/known/confirmed per key), `apps/trip-planner/server/setup/status.ts`
- Modify: `apps/trip-planner/server/search/brief.ts` (`BriefInput` gains `known?: string[]`), route ops (`set_route` gains `known?: string[]`), `apps/trip-planner/flock.app.json` (tables `setup_items`, op `status`, `setup_confirm`, `setup_skip`)
- Test: `apps/trip-planner/server/setup/status.test.ts`

**Interfaces:**
- Keys (spec §3): `where, when, who, from, stay, fare, musts, sites`.
- Table `setup_items(key TEXT PRIMARY KEY, state TEXT CHECK(state IN ('known','confirmed','skipped')), heard TEXT, updated_at INTEGER)`.
- `set_brief` / `set_route` mark each key a write fills. A key listed in `known` gets the state known; otherwise it is confirmed (the person's own words). Field → key mapping:

| Fields | Key |
|---|---|
| place | where |
| start_date, end_date | when |
| adults, children_ages, travellers | who |
| from_place, travel_modes | from |
| stay_kinds, stay_budget_per_night | stay |
| flight_budget_per_person | fare |
| must_haves, must_dos | musts |
| stay_sites, travel_sites | sites |

- `setup_confirm { keys: string[] }` → confirmed. `setup_skip { key }` → skipped. A correction is a new `set_brief` without `known`.
- Needed:
  - `where`, `when`, `who` and `musts`: always.
  - `from`: when any leg is not booked, or there are no legs yet.
  - `stay`: when any stop has no booked stay.
  - `fare`: when an unbooked leg's mode is flight, or `travel_modes` includes flight and a leg is unbooked.
  - `sites`: when anything is unbooked.
- `status {}` → `{ done: boolean, focus: string, act_now?: boolean }`.
  - `done` is true only when every needed key is confirmed or skipped.
  - `focus` lists "Ask back (known): <key>: <heard>" lines, then "Still to ask: <question>" lines (the §3 wording, verbatim), then "Ask all of these in one short message".
  - `act_now` is true once done and no search has run yet (fresh trip) → "Run the first search now".

- [ ] **Step 1:** Write failing tests:
  - (a) Varkala fixture (all legs and stays booked; where/when/who known; musts empty) → `done:false`. Focus has 3 ask-back lines and only the `musts` question, and no from/stay/fare/sites.
  - (b) After `setup_confirm(["where","when","who"])` plus `set_brief({must_dos:["backwaters"]})` → `done:true`.
  - (c) Coorg fixture (where/who/from confirmed, `when` month-only, no bookings) → the focus asks when/from(mode)/stay/musts/sites; `done:false`.
  - (d) Review Focus 4: a known `who` never confirmed stays `done:false` after any number of `status` calls.
  - (e) Review Focus 5 is the same as (a).
- [ ] **Step 2:** `cd apps/trip-planner && bun test server/setup/status.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement items.ts, status.ts and the `known` marks.
- [ ] **Step 4:** Run the test, then the app's full suite (`bun test`). Expected: all pass.
- [ ] **Step 5:** Commit: "feat(trip-planner): setup items, known vs confirmed, status that is done only when confirmed".

### Task 4 (marketplace): manifest setup + offer, setup skill, `apply_setup`, 0.5.0

**Files:**
- Modify: `apps/trip-planner/flock.app.json`:
  - `agentInterface.setup { status: "status", skill: "trip-setup", read: "apply_setup", tools: ["status","set_brief","set_route","set_trip_name","add_booking","setup_confirm","setup_skip","get_route"] }`
  - `agentInterface.offer { label: "Planning a family holiday", order: 3 }`
  - `publishedSkills` entry `trip-setup` with `setup: true`
  - version 0.5.0; `minFlockVersion` = the Flock version containing Tasks 1–2
- Create: `apps/trip-planner/skills/trip-setup/instructions.md`, `apps/trip-planner/server/setup/apply.ts`
- Modify: `apps/trip-planner/CHANGELOG.md`, catalog files
- Test: `apps/trip-planner/server/setup/apply.test.ts`, the manifest contract test (existing `flock.app.json` test, or add one)

**Interfaces:**
- `apply_setup { transcript: string }`: one app-model call (`POST /apps/:appId/model`) reads the transcript for the eight keys. Values quoted from the person's lines are saved confirmed; nothing is refused as a batch. It returns `{ saved: string[] }`. This is the fallback that catches answers Butler did not save.
- The skill text covers:
  - the §3 questions verbatim and the ask-back forms;
  - "Save what the Family Calendar offer and your memory say with `known` naming those fields; what the person typed, save without `known`";
  - "One short message: ask-backs first, then open questions";
  - "A yes to the message confirms every ask-back in it (`setup_confirm`); a correction is saved again without `known`";
  - "Never confirm a known item yourself";
  - "No passport or visa question unless the trip is abroad";
  - "Never ask the trip's name".

- [ ] **Step 1:** Write failing tests:
  - Contract: the manifest parses with `setup`, `offer` and `skill` present, and every `tools` op is declared.
  - `apply_setup`: a fake model returns Review Focus 3 ("yes, but Mum isn't coming", with who known as 3 adults + 1 child). Expect `who` saved confirmed with 2 adults + child; where/when not changed by apply.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement the manifest, skill, apply.ts, version bump and CHANGELOG.
- [ ] **Step 4:** `bun test` (app suite) and `bun run build`. Expected: pass, build clean.
- [ ] **Step 5:** Commit: "feat(trip-planner 0.5.0): its own setup: offer line, setup skill, status, apply_setup".

### Task 4b (marketplace): trip dates follow the travel, and Butler fills the route's options itself

Two fixes from the 35871 run, both in trip-planner, released in 0.5.0 with Task 4.

**1. Trip dates follow the travel.** The trip's header, start row and end row read from the first leg's departure and the last leg's arrival when legs exist, else from the stays. Varkala (train out 25 Dec 22:00, PADDLE CULT 26–29 Dec, train back 29 Dec 15:49 arriving 30 Dec) reads **25–30 Dec**, not 26–29 Dec.

**2. Butler passes the dates (owner decision 2026-11-29).** `add_candidates {row_id, for_dates, items}` is accepted from Butler without a Find job: the app checks `for_dates` against the row (a leg's date; a stay's check-in/check-out) and refuses with `{ok:false, say}` naming the row's dates when they differ. A new read `row_dates {row_id?}` returns each unbooked row's `{row_id, kind, from?, to?, place?, date?|check_in?, check_out?}` so Butler never derives dates itself. `status.act_now` (Task 3) becomes "Fill the route now: for each row in row_dates, search it with Flock's search tool and send the options with add_candidates", replacing "Run the first search now". The Find buttons keep working as today.

**Files:** route date code (`apps/trip-planner/server/` header/start/end rows), the `add_candidates` handler, `flock.app.json` (`row_dates` op, updated `add_candidates` description, setup `tools` gains `row_dates` and `add_candidates`), the trip-setup skill text, tests `server/route-dates.test.ts`, `server/candidates-dates.test.ts`.

- [ ] **Step 1:** Failing tests: (a) the Varkala fixture → header and rows read 25 Dec and 30 Dec; Hyderabad (flight 4 Dec, train 5 Dec 21:05 overnight) → 4–6 Dec; a stays-only trip → the stay dates. (b) `add_candidates` with no Find job and the row's own dates → options saved on the row; with other dates → refused, `say` names the row's dates. (c) `row_dates` on the Coorg fixture lists the leg out, the stay and the leg back with their dates, and omits booked rows.
- [ ] **Step 2:** Run them. Expected: FAIL. **Step 3:** Implement. **Step 4:** App suite + `bun run build`. Expected: pass.
- [ ] **Step 5:** Commit: "feat(trip-planner): trip dates follow the travel; Butler fills a route row with its own dates".

### Task 5 (marketplace): Butler SOUL 1.11.4

**Files:**
- Modify: `templates/family-butler/SOUL.md` ("Trips from the calendar", ~lines 93-100)
- Modify: `templates/family-butler/flock.template.json` (1.11.4), `CHANGELOG.md`
- Test: `templates/family-butler/tests/template.test.ts`

**New section content (replacing the Flock Assistant delegation):**
- **Yes:**
  - Find the `offer_id` (`trip_offers`) and call `trip_offer_answer` yes.
  - Name the trip (rule unchanged).
  - Call `member_choose_help { app: "trip-planner", new_copy: true, name }` in this chat.
  - Once the app is ready, read `trip_offer_events`. Call `set_trip_name`, then `set_route` and `set_brief` with `known` naming every field taken from the offer or from your memory. Then one `add_booking` per booking (rules unchanged: no cancelled booking, ref = PNR/confirmation, changed_at).
  - Then follow the setup-focus block.
- **A trip asked for in chat:** the same, with no offer. What they said is saved without `known`.
- **Names and ages:**
  - Values from household facts are passed without `known`.
  - Values found only in your memory are passed with `known`.
  - When `who` is confirmed, keep each person's age with `household_fact set` (for example `children-ages`: "Agastya, 6 (Nov 2026)").

- [ ] **Step 1:** Add failing template test assertions:
  - SOUL contains `new_copy: true` and `known`.
  - SOUL does not contain "ask the Flock Assistant for the app" in the trips section.
  - Version 1.11.4.
- [ ] **Step 2:** Run `bun test tests/template.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Edit SOUL, version and CHANGELOG.
- [ ] **Step 4:** Re-run. Expected: PASS.
- [ ] **Step 5:** Commit: "feat(family-butler 1.11.4): a trip's Yes makes its own Trip Planner copy and sets it up in the group".

### Task 6: Five simulated runs

**Files:** `apps/trip-planner/sim/trip-setup.sim.ts` (or the stage setup sim harness if one exists: `git grep -l "setup.*sim" origin/stage`), with transcripts under `.superpowers/sdd/2026-11-29-trip-yes-to-app/sims/`.

Scenarios:
1. Varkala booked: one yes plus a must-do.
2. Hyderabad booked: flight + train; stay unbooked, so `stay` and `sites` are asked.
3. Coorg fresh.
4. Two offers answered yes back to back (Review Focus 2).
5. A correction plus another member replying in the group (Review Focus 1 and 3).

Must pass in each scenario:
- one app copy per trip;
- every needed key confirmed or skipped before `done`;
- no known item confirmed without a family line after it;
- no question asked twice;
- no passport question;
- no link in any group line;
- `children_ages` set when a child goes, and the trip shows "2 adults, 1 child (6)", never "3 adults";
- trip dates follow the travel (Varkala 25–30 Dec);
- every unbooked route row has options after setup, with no Find pressed.

- [ ] **Step 1:** Build the sim with a real Butler turn on a scratch instance (stage-based, its own FLOCK_HOME, private TMUX_TMPDIR) and a simulated family.
- [ ] **Step 2:** Run the 5 scenarios. Expected: 5/5 pass. On a failure, fix it in the owning task (app or Flock) with a RED→GREEN test, then re-run all 5.
- [ ] **Step 3:** Write the results to `task-6-report.md`. Commit the sim files.

### Task 7: Live proof on a stage-based instance

**Files:** none new. Report: `.superpowers/sdd/2026-11-29-trip-yes-to-app/task-7-report.md`, screens in `screens/`.

- [ ] **Step 1:** Launch a stage-based instance from `~/Developer/flock-trip-stage` on a free port (not 35625; not 35850 without asking). Use its own FLOCK_HOME on a persistent path (not /tmp), `FLOCK_APP_SOURCES_DIR` = the merged marketplace, and its own Redis db. Do not touch 35871's data; copy what is needed instead of moving it.
- [ ] **Step 2:** Booked trips. Seed the Family Calendar with the Varkala and Hyderabad booking events, as on 35871 (Email Desk push or the copied app db). Let `tripOfferRoutine` ask, then answer Yes in the Family group. Expected for each:
  - a new copy, with no sample trip;
  - one ask-back message;
  - after a yes: route, bookings, `children_ages` [6], and the travellers shown as "2 adults, 1 child (6)"; Varkala dated 25–30 Dec; every unbooked row has options;
  - Family Calendar events merged, with no duplicates.
- [ ] **Step 3:** Fresh trip. In the Family group: "Plan a family trip to Coorg for 3 nights in January, 2 adults and a 6-year-old. From Bengaluru." Expected: a new copy; only dates/mode/stay/musts/sites asked; after the last answer every route row has options with no Find pressed.
- [ ] **Step 4:** Record the screens and a log excerpt for each.
- [ ] **Step 5:** Butler template upgrade: an instance whose Butler SOUL was edited gets the 1.11.4 trips section through the normal upgrade, with no hand patch.
- [ ] **Step 6:** Hand to the owner to test both paths. No merge to stage, push or PR until they say so.

---

## Rev 3 (owner 2026-11-29, spec 2026-11-29-trip-setup-and-options-design.md)

Task 6 sims stopped mid-round. Task 8 (Flock: apps may search) and Task 9 (Trip Planner `find` in code, setup's end starts it, Butler 1.11.7) — briefs in the SDD workspace (task-8-brief.md, task-9-brief.md). Then Task 6 (sims, extended: fresh trip, booked Varkala + Hyderabad from email → Butler → Yes, prep/reminders around the trip, and updates) and Task 7 (live proof).
