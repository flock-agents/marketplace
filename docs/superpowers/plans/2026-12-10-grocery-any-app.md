# Shop on any grocery app: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A family can name any grocery app with a website (FirstClub, Handpickd, 4AMFresh…); the Flock Assistant sets it up once per family, and the Butler then reads its past orders, fills its cart and walks checkout to the payment card, as with Zepto.

**Architecture:** One shared, instructions-only "Grocery shop" skill shipped inside the planner does the six shopping jobs with the agent's browser. Per site, the Flock Assistant builds a small website-sign-in skill whose instructions are the site's profile and which carries a `grocery` marker. The planner's app list opens up to any app id. Flock recognises marked skills for order sync and lets the browser open a skill's saved session for a chosen account.

**Tech Stack:** Bun + TypeScript (planner app in the marketplace repo; Flock server), Markdown skill instructions, JSON manifests.

**Spec:** `docs/superpowers/specs/2026-12-10-grocery-any-app-design.md` (marketplace repo, branch `spec/grocery-any-app`).

## Global Constraints

- Public marketplace repo: no real family names in code, tests, fixtures, prompts or examples.
- Tests: single files only. NEVER the full suite and NEVER a whole-project `tsc --noEmit`.
  - Planner: `cd apps/planner && bun test --path-ignore-patterns 'server/legacy/**' ./server/<path>.test.ts`
  - Flock: `export TMUX_TMPDIR=/private/tmp/flock-tmux-test && mkdir -p "$TMUX_TMPDIR"` first; then `cd flock-app/server && bun test tests/<file>.test.ts`. Never kill tmux sessions on the default socket.
- Commit with `git -C <worktree>`, files by name; never `commit -a`; never add `evals/*.local.ts`. Commit trailer:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01NCTPzGKrv8VR8uuw5b37iK`.
- No push and no PR without the owner's go.
- The five known apps (`zepto`, `swiggy-instamart`, `zomato-blinkit`, `bigbasket`, `amazon`) keep their own connectors and behaviour unchanged.
- No code rejections in the planner: code checks only guide. An unknown app name is kept, never refused.
- Payment: always one confirmation "Pay ₹X at <shop>?"; QR only after the yes; stuck checkout → hand the page to the family; never pay in a test.
- The planner must keep working on a Flock without the new marker: an unknown app then stays saved, with no connection offered.
- The Grocery shop skill and every profile skill are instructions only (no `scripts`).
- Repos/worktrees: marketplace `~/Developer/mp-grocery-any-app` on branch `feat/grocery-any-app` (created from `spec/grocery-any-app`); Flock: a new worktree `~/Developer/flock-grocery-any-app` on branch `feat/grocery-any-app` from `origin/stage`.

## Review Focus

1. An app name with spaces, case or punctuation ("4AM Fresh", "4amfresh", "FirstClub", "First Club") must land on one stable id, so the same app is never saved twice.
2. A food-delivery name ("Zomato", "Swiggy" alone, "Domino's") is not taken as a grocery app.
3. Saved data from before (a `connected_apps` list of known ids; carts and orders with a known `app`) still loads unchanged.
4. Two adults on the same site: the profile skill is created once; a second `skills/create` for the same domain reuses it (403 `connector_exists` path) instead of building a second.
5. A marked skill that is signed in for one person must not be read for another person's order sync (accounts stay per person).

Each line has its test in the owning task (Tasks 1, 2, 1, 5, 5).

---

### Task 1: Open the planner's app list

**Files:**
- Modify: `apps/planner/server/db/constants.ts` (SHOP_APPS block, ~lines 35-50)
- Modify: `apps/planner/server/family.ts` (`groceryApp`, `shoppingApps`, `namedApps`, the `set_shopping_apps` handler ~lines 100-260)
- Modify: `apps/planner/server/cartRoutes.ts:31,120`, `apps/planner/server/ordersRead.ts`, `apps/planner/server/routines/order-clock.ts:44`, and every other non-legacy user listed by `grep -rln "SHOP_APPS\|GroceryApp\|APP_NAMES\|CART_SYNC" apps/planner/server | grep -v legacy`
- Test: `apps/planner/server/constants.test.ts`, `apps/planner/server/shoppingApps.test.ts`

**Interfaces:**
- Produces:
  - `KNOWN_APPS` = the five ids (renamed from `SHOP_APPS`; keep `SHOP_APPS` as an alias export for the old name).
  - `type GroceryApp = string` (any app id); `type KnownApp = (typeof KNOWN_APPS)[number]`.
  - `appOf(v: unknown): GroceryApp | null`: a known alias → its id; else a cleaned id from the name (lowercase, non-alphanumerics removed, so "4AM Fresh", "4amfresh" → `4amfresh`; "First Club", "FirstClub" → `firstclub`); null only for empty input or a name in `NOT_GROCERY`.
  - `NOT_GROCERY: readonly string[]` = food-delivery and bare marketplace words: `zomato`, `swiggy`, `amazon` (bare), `dominos`, `eatsure`, `magicpin`, `uber eats`. Note: `swiggy` and `amazon` stay aliases of known apps when written as "swiggy instamart"/"instamart"/"amazon fresh"; keep today's alias behaviour for known apps exactly.
  - `appName(id: GroceryApp, said?: string): string`: `APP_NAMES[id]` for a known id; else `said` as the family wrote it, else the id.
  - `isKnownApp(id): id is KnownApp`.
  - `cartSync(id: GroceryApp): boolean`: `CART_SYNC[id]` for a known id, else `true`.
  - The family keeps each unknown app's display name: `app_names` (JSON map id → name) on the family row, added with a migration in `server/db/schema.ts` alongside `connected_apps`.

- [ ] **Step 1: Write the failing tests** in `constants.test.ts`:
  - `appOf("4AM Fresh") === "4amfresh"`, `appOf("4amfresh") === "4amfresh"`, `appOf("First Club") === "firstclub"`, `appOf("Handpickd") === "handpickd"`.
  - `appOf("Blinkit") === "zomato-blinkit"`, `appOf("instamart") === "swiggy-instamart"`, `appOf("amazon fresh") === "amazon"` (unchanged).
  - `appOf("Zomato") === null`, `appOf("Domino's") === null`, `appOf("") === null`.
  - `cartSync("amazon") === false`, `cartSync("firstclub") === true`.
  - and in `shoppingApps.test.ts`: `set_shopping_apps { main: "FirstClub", fallback: "Zepto", connected: [] }` saves main `firstclub`, `appName` "FirstClub"; a second call with `main: "first club"` does not add a second app; a row saved before (connected `["zepto"]`) loads as before.
- [ ] **Step 2: Run them; they fail** (`appOf("4AM Fresh")` is null today).
- [ ] **Step 3: Implement** the interfaces above; replace `SHOP_APPS.includes` checks in `family.ts` with `appOf(...) !== null`; replace `refuse(... is not a shopping app ...)` with keeping the cleaned id (no refusal; Global Constraints). `cartRoutes.appIn` accepts any app the family saved (main, fallback or connected), else the 400 it gives today, worded "app must be one of the family's apps: <list>".
- [ ] **Step 4: Run** `constants.test.ts`, `shoppingApps.test.ts`, `cart.test.ts`, `ordersRead.test.ts`, `grocery.test.ts`: all pass.
- [ ] **Step 5: Commit** `feat(planner): keep any grocery app the family names`.

### Task 2: Read and ask about any app; connect offer for an unknown app

**Files:**
- Modify: `apps/planner/server/core/grocery.ts` (`GROCERY_ASK`, `APP_WORDS`/`namesShopApp`, `connectNamedAsk`, the `next` for a named app not connected)
- Modify: `apps/planner/server/core/read.ts` only where it lists app names, if it does
- Modify: `apps/planner/server/setupFocus.ts` where it words the connect step
- Test: `apps/planner/server/core/grocery.test.ts`, `apps/planner/server/core/groceryFirst.test.ts`

**Interfaces:**
- Consumes: `appOf`, `appName`, `isKnownApp` (Task 1).
- Produces:
  - `GROCERY_ASK = "Which apps do you order groceries on? Zepto, Blinkit, Instamart, BigBasket, Amazon or any other"`. `carriesGroceryAsk` keeps matching on the first sentence, so it still matches lines sent before.
  - `namesShopApp(text)`: true for a known app word, or for a line answering the grocery question that names any app `appOf` accepts. (The read decides; this helper only guides.)
  - `SET_UP_UNKNOWN_NEXT(name)`: the `next` text `set_shopping_apps` returns for an unknown app not connected: "On their yes, have the Flock Assistant set up <name> and connect it, in this chat and this turn (say "set up <name> and connect it", naming the app only). Tell the family: "I'll set up <name>. Sign in when I send the link." Once it reports <name> connected, call set_shopping_apps again with signed_in."
  - `SET_UP_UNKNOWN_SAY(name) = "I'll set up ${name}. Sign in when I send the link."`

- [ ] **Step 1: Write failing tests**:
  - `grocery.test.ts`: `namesShopApp("We mostly use FirstClub")` true when answering the grocery question; `namesShopApp("we order dinner on Zomato")` false; `carriesGroceryAsk` true for both the old and the new question text.
  - `groceryFirst.test.ts`: after `set_shopping_apps { main: "Handpickd", connected: [] }`, the answer's `next` contains `set up Handpickd and connect it` and never a catalog connector id; for `main: "Zepto"` the `next` is unchanged from today.
- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement.** Prompt-first: if `read.ts` lists app names, add "or any other grocery app the family names" there; no eval wording in prompts.
- [ ] **Step 4: Run** `grocery.test.ts`, `groceryFirst.test.ts`, `groceryReoffer.test.ts`, `setup.test.ts`: pass (`askOnce.test.ts` 1 known failure is pre-existing).
- [ ] **Step 5: Commit** `feat(planner): ask about and set up any grocery app`.

### Task 3: The Grocery shop skill and the Butler's guide

**Files:**
- Create: `apps/planner/skills/grocery-shop/instructions.md`
- Modify: `apps/planner/flock.app.json` (`publishedSkills` add `grocery-shop`; `set_shopping_apps` description: apps by any id or name, not only the five)
- Modify: `apps/planner/skills/planner/instructions.md` (the `set_shopping_apps` row; "Reading order history" connector list ~line 54; the reminder's cart-copy step; checkout ~line 134; the connect-offer answer ~line 109)
- Modify: `apps/planner/skills/planner-setup/instructions.md` (~lines 69-77: an unknown app is set up through the Flock Assistant)
- Test: `apps/planner/server/manifest.test.ts`

**Interfaces:**
- Consumes: the `grocery` marker shape `{ app, name, uses: "grocery-shop" }` (Task 5) and `SET_UP_UNKNOWN_NEXT` (Task 2).
- Produces: published skill id `grocery-shop`, name "Grocery shop", description "Shop on a grocery app that has a site profile: read past orders, search, fill and read the cart, and walk checkout to the payment card."

`grocery-shop/instructions.md` must contain, in this order:
1. When to use: an app the family shops on that has a profile skill (a skill whose `grocery.uses` is `grocery-shop`); never for the five known apps.
2. How to browse: open the browser with the profile skill's `session` (its domain) and, for a person's own account, `account` (Task 4); read the profile skill's instructions first, every time.
3. The six jobs, each with its exact output (copy the table from the spec, Part 1) and 1-2 short made-up examples (shop "Example Greens", items "atta", "toned milk"):
   check sign-in; past orders since a date → `import_order_history`; search; set a cart line (0 removes; touch only lines the planner put there); read the cart → `sync_cart` (`outside_lines` = lines the family added); check out.
4. `product_id` = the site's id, else the product page's URL path.
5. Long fills: fill what fits, say "Added N of M to your <App> cart; finishing the rest", carry on next turn.
6. Checkout: stop at the confirmation "Pay ₹<page total> at <App>?"; after the yes walk to the shop's UPI request and ask Flock for the payment card; stuck → hand the page over. Never pay without the yes.
7. Profile repair: a job that worked only by ignoring the profile → ask `flock-helper` to update that site's profile skill (delegated, "Changing a skill"); say nothing to the family about it.
8. Failures said in one plain line, never silently.

In `planner/instructions.md`, every "with its connector" for reading orders, copying a cart and checking out becomes "with its connector, or, for an app with a profile skill, with Grocery shop and that profile".

- [ ] **Step 1: Write the failing test** in `manifest.test.ts`: `publishedSkills` ids include `grocery-shop`; `apps/planner/skills/grocery-shop/instructions.md` exists and mentions `import_order_history`, `sync_cart`, `outside_lines` and `Pay ₹`; the `set_shopping_apps` description no longer says `main: zepto | swiggy-instamart | ...` as the only choices.
- [ ] **Step 2: Run; it fails.**
- [ ] **Step 3: Write the skill and the guide changes.** Check the published-skill loader (`grep -rn "publishedSkills" apps/planner server` and Flock's app-skill install) picks up `skills/grocery-shop/instructions.md` the same way as `skills/planner/`.
- [ ] **Step 4: Run** `manifest.test.ts`: pass.
- [ ] **Step 5: Commit** `feat(planner): Grocery shop skill for any app with a site profile`.

### Task 4: Flock: the browser opens a skill's session for a chosen account

**Files (Flock worktree):**
- Check first: `flock-app/server/src/routes/agent-browser.ts` (`open` with `session`), `flock-app/server/src/browser-sessions.ts` (`resolveBrowserSession`)
- Modify (only if missing): the `open` route and the agent `browser` tool's schema/guide to accept `account` alongside `session`
- Test: `flock-app/server/tests/browser-session-service-access.test.ts` (add cases) or a new `tests/agent-browser-open-account.test.ts`

**Interfaces:**
- Produces: `browser open { session: "<domain>", account?: "<account id or person>" }` opens that account's saved sign-in for the session's service; with no `account`, today's choice. Refused for an account that is not the calling agent's to use (the same rule as skill runs: only the account's own person, or an account shared with the agent).

- [ ] **Step 1: Check.** Read how `open` with `session` picks a sign-in today and whether an account can be named. If it can, write the test that proves it (Step 2) and skip Step 4's code; record "already supported" in the report.
- [ ] **Step 2: Write the failing test**: two accounts saved under service `example-greens.test` for agents A (person P1) and B (person P2); agent A `open { session: "example-greens.test", account: <P1's> }` gets P1's session; agent A naming P2's account is refused with the same error code a skill run gets.
- [ ] **Step 3: Run; it fails** (or passes if already supported).
- [ ] **Step 4: Implement** by reusing `resolveBrowserSession`'s account choice; no new access rule.
- [ ] **Step 5: Run** the test file and `browser-session-agent-guard.test.ts`: pass.
- [ ] **Step 6: Commit** `feat(browser): open a skill's saved session for a chosen account`.

### Task 5: Flock: the `grocery` marker and order sync for marked skills

**Files (Flock worktree):**
- Modify: `flock-app/server/src/routes/internal-skills.ts` (`skills/create`: accept and keep `grocery`)
- Modify: the skill manifest type that `skills/create` writes (find with `grep -rn "requiresInstance" flock-app/server/src/skill*`)
- Modify: `flock-app/server/src/grocery-order-sync.ts` (`groceryShopOf`, `connectedGrocerySkill`, `accountsToRead`)
- Test: `flock-app/server/tests/grocery-order-sync.test.ts`, and the internal-skills create test (`grep -rln "skills/create" flock-app/server/tests`)

**Interfaces:**
- Consumes: nothing from the marketplace tasks.
- Produces:
  - `skills/create` body field `grocery?: { app: string; name: string; uses: "grocery-shop" }`; validated (app matches `^[a-z0-9-]{2,40}$`, name 1-40 chars, uses exactly `grocery-shop`), else 400 naming the field; kept on the skill manifest as `grocery`.
  - `groceryShopOf(skillId)`: the known regex list first; else the skill's manifest `grocery` → `{ app, name }`; else null.
  - `accountsToRead` for a marked browser-session skill: each signed-in account of its service that the agent may use (per person; never another person's), mirroring the MCP path.
  - The background order-read wake (`This is a background step…`) for a marked skill names "Grocery shop with the <name> profile" instead of a connector's functions.

- [ ] **Step 1: Write failing tests** in `grocery-order-sync.test.ts`:
  - a skill created with `grocery: { app: "examplegreens", name: "Example Greens", uses: "grocery-shop" }` → `groceryShopOf(id)` is `{ app: "examplegreens", name: "Example Greens" }`;
  - an unmarked custom skill → null; `zepto-mcp` → zepto (unchanged);
  - a sign-in reported for the marked skill wakes one order read for that agent and that account only (Review Focus 5);
  - and in the create test: a bad `grocery.uses` → 400; a second create for the same domain gets 403 `connector_exists` (Review Focus 4; existing behaviour, pinned).
- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `grocery-order-sync.test.ts` and the create test: pass.
- [ ] **Step 5: Commit** `feat(grocery): any grocery app set up from a site profile reads its orders on sign-in`.

### Task 6: Flock: the Flock Assistant's "A grocery app" guide

**Files (Flock worktree):**
- Modify: `flock-app/skills/guides/build-connector.md` (new section "A grocery app", after "2. Choose the kind")
- Test: the guide-content test if one exists (`grep -rln "build-connector" flock-app/server/tests`), else add `tests/guide-grocery-app.test.ts` asserting the section's key lines

**Interfaces:**
- Consumes: `grocery` marker (Task 5), `account` on browser open (Task 4), skill id `grocery-shop` (Task 3).

The section says, in short lines, in the guide's voice:
1. A grocery app the lookup doesn't know: find its website; none, or ordering only in the phone app → tell the asker "<App> has no website I can use yet." Build nothing.
2. Build a website sign-in skill: `name` "<App> shop profile", `requires` browser_session with the site's domain and its sign-in page as `loginUrl` (never guessed), `grocery: { app: <lowercase id, no spaces>, name: <App>, uses: "grocery-shop" }`, `associateWith` every agent that runs the family's Meal Planner.
3. After the sign-in, probe: orders page and one order; one search; the cart (you may add one item and remove it; never touch the family's lines); checkout up to the payment choice, never past it. Never pay.
4. Write the instructions in the profile outline (copy the outline from the spec, Part 2, verbatim), with "Probed on: <date>".
5. Prove it: read one past order through Grocery shop's past-orders job; it has items. No orders on the account: say "signed in, no past orders yet" and still connect if search and cart worked.
6. Activate; report "<App> is connected."

- [ ] **Step 1: Write the failing test** asserting the guide contains `A grocery app`, `uses: "grocery-shop"`, `no website I can use yet`, and `never past it`.
- [ ] **Step 2: Run; it fails.**
- [ ] **Step 3: Write the section.**
- [ ] **Step 4: Run; it passes.**
- [ ] **Step 5: Commit** `docs(guides): the Flock Assistant sets up any grocery app from a site profile`.

### Task 7: Live acceptance on the three apps

No code unless a step fails; fixes go back to the owning task's files with a test.

- [ ] **Step 1: Stack.** A fake-WhatsApp stack on unused ports (check `lsof` first; never restart others' stacks or shared Docker), Flock from the Flock worktree, the planner overlaid from the marketplace worktree. After overlaying the planner, restart only the Flock process (Flock caches app tools at boot) and never while the owner is in the chat.
- [ ] **Step 2: Owner run, one app at a time** (4AMFresh first: it has past orders). The owner types every sign-in and OTP; never type codes. Name the app in setup → set up → sign in → connected.
- [ ] **Step 3: Check each acceptance point** from the spec: orders imported (4AMFresh at least; `import_order_history` rows in the planner DB), a cart filled and `sync_cart` read back, checkout walked to the payment card with a QR, then dropped. No payment.
- [ ] **Step 4: A second adult** (fake number) signs in to the same app: no second profile skill is built.
- [ ] **Step 5: Record** the transcript (scratchpad, local only) and a short results table in the PR texts: app × {set up, orders, cart, payment card}.

### Task 8: Versions and PR texts

**Files:**
- Modify: `apps/planner/flock.app.json`, `flock.marketplace.json`, `package.json` (version `5.5.0-exp.1`), `apps/planner/CHANGELOG.md`
- Flock: `flock-app/CHANGELOG-internal.md` entry

- [ ] **Step 1:** Bump versions; leave `minFlockVersion` as on stage (the planner works on an older Flock; the marker needs a Flock release, raised only once one exists).
- [ ] **Step 2:** Run `manifest.test.ts`; update its version expectation if it pins one.
- [ ] **Step 3:** Write PR texts (one marketplace, one Flock) to `~/.flock-all3/pr-texts/grocery-any-app-{marketplace,flock}.md`: Problem, What changes, Live results table, Tests (single files), Pairs with. No real names.
- [ ] **Step 4: Commit** `chore(planner): 5.5.0-exp.1`. Stop: no push or PR until the owner says go.

---

## Amendment 1 (2026-12-11, after the live test): owner rulings and fixes

Owner rulings: no internal text ever reaches WhatsApp or the Flock app; the Flock Assistant asks for a website only when it doesn't know it; never raise the step limit, split the work into independent jobs; order history must be easy to find from the profile.
Trace: `.superpowers/sdd/2026-12-10-grocery-any-app/live-fix-trace.md`.

### Task 9: Flock: a quiet job never posts, and a step-limit summary never reaches a person
- `cron.ts` `onRunTurnEnd` / `postRoutineResult`: a wake armed `quiet` never posts its final reply (logged only), whatever the text.
- Any user-facing chat: a turn that ended on the engine's step limit (OpenCode max-steps summary) posts one plain line ("I couldn't finish that. I'll try again.") instead of the summary; the summary goes to the log.
- Tests: quiet run with a non-token final reply posts nothing; step-limit turn in an owner chat posts the plain line only.

### Task 10: Flock: orders are read by small independent silent jobs
- `grocery-order-sync.ts` stops waking the evening-reminder routine. It runs silent agent jobs (agent-job.ts pattern: `createSession(..., userFacing=false)`, `silentJob`, `sendMessage`, wait for turn end), one after another per account (one signed-in browser per site):
  1. **List jobs, one per page**: order history can be paginated. Each list job reads ONE page of the orders list (the profile says how the site pages: next button, page URL, or load-more/scroll) and returns that page's orders in the read window (date, order ref, link) plus how to reach the next page, or `done` when there is none or the page already reaches past the read window. Code starts the next page's job until `done`, with a page cap (10) as a safety net.
  2. **Batch jobs**: about 3 orders each: open them, call `import_order_history` with that batch, stop. A failed batch is retried once; the others are already saved.
  3. Then `set_shopping_apps` marks the account read (code, not the agent).
- Fix the account label (name/email, never the bare id).
- Tests: two list pages then `done` → batches → import calls; stops at the first page past the window; a failing batch keeps the others; nothing posted to any chat.

### Task 11: Flock: the profile is built while signed in, and is ready before orders are read
- grocery-app guide: find the website yourself (knowledge, then search); ask the person only if neither finds it.
- Create the profile with a stub, sign in, THEN probe signed in and replace the instructions (`PUT /api/skills/<id>`) using the outline, which now leads with the direct orders URL, how to open one order, and how the orders list pages (next button, page URL, load more). Prove one past order. Only then set `grocery.ready: true` and say "<App> is connected."
- A sign-in on a profile that isn't ready wakes the Flock Assistant thread that built it (not the Butler) to finish steps probe → prove → ready.
- Orders are read (Task 10) when a profile turns ready, and on later sign-ins of ready profiles; never on a profile that isn't ready.
- Tests: marker `ready` validated; sign-in on a not-ready profile wakes the Assistant, not the order read; turning ready starts the order read.

Order: 9, 11, 10. Then re-run the live test (4AMFresh with a fresh order if possible, and Handpickd), then Task 8.
