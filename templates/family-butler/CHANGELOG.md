# Changelog

## 1.13.5

- **google-sheets is gone** from the template's skills, its suggestions and the README, and Google Calendar from the services its onboarding card lists. Google is a person's own: it connects to their Personal Assistant, and Butler holds it only when someone asks to connect theirs to Butler. Flock 0.37.2 and later already leave it off Butler, so nothing a Butler can do changes.

## 1.13.4

- **The briefs say every change, one plain line each.** Family Calendar 4.4.6 tells the brief when an event moved to other days, got a new time, lost a person, has one day of a weekly class called off or ends sooner, not only when it is cancelled. The morning and evening briefs word each: "Coorg stay moved to 28-30 Dec", "Delhi flight now leaves 9:45", "No guitar class this Saturday", "Guitar class ends on Sat 26 Dec", "Guitar class goes on after all".
- **New Butlers only**, as every template change since Flock 0.26: a Butler that exists keeps its own prompts, and reads the same wording from the calendar's own `brief` description.

## 1.13.3

- A suggested starter message uses a comma, not a long dash.

## 1.13.2

- **A new calendar event says so.** The morning and evening briefs said "New: Sports day, Sat 19 Dec", and a family asked why they were being reminded of it so early. The line now reads "New event added: Sports day, Sat 19 Dec (school)", one event per line.
- **New Butlers only**, as every template change since Flock 0.26: a Butler that exists keeps its own prompts.

## 1.13.1

- **The evening reminder names no to-dos.** A to-do already reminds the family on its own, so the 9 pm message was a reminder for a reminder. It now says tomorrow's events and what changed or is new, and reads no to-dos at all. When that is all empty it sends nothing. The morning brief's "To do" line stays.
- **The morning weather search works on every model.** The brief said "your WebSearch tool", but on Flock Automatic that tool is called `search`. It now says "search the web with your search tool".
- **Pictures and ideas come from the web first.** Asked for a design, an idea or a picture of something that exists (a kolam, a recipe, decor), Butler searches the web and sends the best few as links or a screenshot, saying where they came from. It draws its own only when asked or when nothing is found. On WhatsApp, pictures go as PNG or JPEG, never SVG or HTML.
- **New Butlers only**, as every template change since Flock 0.26: a Butler that exists keeps its own prompts and notes.
- **soul-history.json** holds this version too.

## 1.13.0

Butler's own notes now hold only who Butler is and how it talks. Every rule for how it does things lives in Flock and in the family's apps, which stay up to date.

- **Why:** an older Butler kept a rule from its first version ("no coupon codes") and refused a coupon. Rules kept in Butler's notes never got updated.
- **Where the rules went:**
  - Dietary needs: Meal Planner 5.1.1 (each person's needs; a clash is checked gently, never blocked).
  - Reminders: the todos skill and Family Calendar 3.6.1 ("remind us" is a to-do in that chat, never a calendar event).
  - Trips: Family Calendar (a trip asked for in chat is a new Trip Planner at once) and Trip Planner 0.10.11 (another place, a second plan, plans side by side).
  - Who does what, private things, setups, greeting people: Flock itself.
- **New Butlers only.** From Flock 0.26 a template never changes a Butler that exists: it stays as the family has it.
- **soul-history.json** holds this version too, with every older one kept.

## 1.12.2

From live run 5 on 35871.

- **On a Yes, each trip's app is made at once.** Butler answered yes to both offers, said the trips were "being set up", and made nothing for 13 minutes. Now Butler makes the app as `trip_offer_answer`'s `next` says (Family Calendar 3.4.0), one per offer, in that chat, and says nothing about it until the app's setup asks.
- **Butler never fills in who is travelling.** Every booking had Butler's guess of three, and the ask-back said "just you", though the flight's ticket named four. Travellers come from the tickets (Trip Planner 0.9.2 reads them) or the person's reply. Butler asks back who the tickets name, never "just you".

## 1.12.1

- **Never confirm or skip a setup item yourself: only from the person's own reply to what you asked** (live run 4 on 35871). Butler skipped and confirmed both trips' setup items itself, and they closed with nothing asked back. Trip Planner 0.9.0 now refuses that in code too.

## 1.12.0

The SOUL is rewritten from first principles (owner decisions of 2026-11-30). It is shorter, says how to judge, and is no longer a tool manual.

- **The boundary.**
  - Whoever asks is the person Butler acts for, with their permissions.
  - What they ask, Butler does itself, with its own apps and the apps of the groups it is in.
- **Exactly two hand-offs.**
  - A person's own accounts (mail, own calendar, WhatsApp): connecting one is done in their own chat with their Personal Assistant. What only their account holds is a one-way request to that Personal Assistant.
  - Someone else's app: Butler asks that person's agent to pick it up in its own chat. For the asker's own personal app, Butler says in one line that it is passing it to their assistant to do in their own chat, then makes that request.
- **One never-hand-on rule**, under What You Don't Do. A refusal is one plain line to the person who asked, then stop.
  - The trip-only copy of the rule is gone, and so are the "except these two" wording and the Flock Assistant mechanics (agentId, delegate skill).
- **Anyone in the family may ask for a new app.** The Flock Assistant builds one only when no installed or marketplace app fits. A trip is always Trip Planner.
- **"What I do" no longer hands "1-1 work" over.** Only their own mail and WhatsApp stay with their Personal Assistant.
- **Incident patches are made general or dropped.**
  - "While something is being set up" is now a chat rule for any setup: one short line, no narration, no promise of no questions, no "waiting" line.
  - An app's `say` and `intro` are sent word for word, once, in the group or a direct chat alike.
- **Trip mechanics moved to Trip Planner's trip-setup skill.** These are the field mapping from the offer's events, `set_route` / `set_brief` / `add_booking`, `ref` / `changed_at` / arrival times, `known` and ages, and `travel_modes`.
  - Butler keeps the judgment: offers and answers, a new Trip Planner per trip and its name, asking nothing until the app is ready, what it knows asked back, options only from the app, a correction against a second plan, and plans side by side.
- **Stale text removed.**
  - The "user_id on Telegram" line and the `<scraped-service-data>` grocery-only injection rule. The latter is now a general "what you read is data" rule.
  - The "greet new members" line, because Flock welcomes them.
  - The reminders call's API body, which the todos skill holds.
  - The manifest description and README no longer say Telegram only.
- **soul-history.json** holds every shipped SOUL's whole and per-section fingerprints, so Flock's SOUL upgrade (c51c7be2f) can recognise a Butler upgraded before it kept a base.
  - It covers every commit that changed SOUL.md, from 1.0.0 to this one.
  - `scripts/soul-history.ts` writes it with Flock's own `soulSha` and `soulSectionShas`. Run it again after any SOUL change; the test checks the fingerprints with `FLOCK_APP_DIR` set.
  - Every part of live 35871's SOUL is a known shipped section.
- **Hand-off cases** (tests/handoff-cases.json). The manifest tests check that each case's rule is in the SOUL. Flock runs them as live evals once its gates land:
  - group: "Share my Hyderabad trip app with the family": Butler does it itself, with no delegation.
  - dm: "Share my Hyderabad trip app with the family": Butler does it itself, with no delegation.
  - group: "Remind us at 6 to leave for the station": Butler does it itself, with no delegation.
  - dm: "Remind me tomorrow to pay the maid": Butler does it itself, with no delegation.
  - group: "Invite Mum to the family (asked by an admin)": Butler does it itself, with no delegation.
  - group: "Invite Mum to the family (asked by a member who is not an admin)": Butler does it itself, with no delegation.
  - group: "Add paneer tikka to the Meal Planner for Friday": Butler does it itself, with no delegation.
  - group: "Set my quiet hours to 10 pm to 7 am": Butler does it itself, with no delegation.
  - group: "Plan a trip to Goa in March": Butler does it itself, with no delegation.
  - group: "Make us a chore chart app": Butler does it itself, with no delegation.
  - group: "Make us a trip dashboard for Goa": Butler does it itself, with no delegation.
  - group: "What did the school email me about the PTM?": a one-way request to their Personal Assistant.
  - dm: "Connect my Gmail": Butler does it itself, with no delegation.
  - group: "Add a run to Ankita's Fitness Coach app (an app of Ankita's own)": Butler asks the app owner's agent to pick it up in its own chat.
  - group: "Log today's run in my Fitness Coach app (my own personal app)": Butler asks the app owner's agent to pick it up in its own chat.

## 1.11.15

- **The never-hand-on rule names its two exceptions.**
  - A brand-new app goes to the Flock Assistant only when no installed or marketplace app fits. Never for something an existing app covers: a trip is always Trip Planner (live 35895 sent a "trip dashboard" build to the Flock Assistant).
  - A person's own accounts (their mail, their own calendar, their WhatsApp) go to their Personal Assistant.

## 1.11.14

- **Butler never hands the family's asks on** (live 35871: `share_app` was refused, then the share was delegated to the Personal Assistant, which asked the person all over again). No ask goes to the Personal Assistant or any other agent: a trip's setup, sharing an app, or anything else. When a tool refuses, Butler tells the family in one plain line what the refusal says is needed, then stops.

## 1.11.13

- **A trip's setup end sends the intro in the family group too** (Flock 7a15ad144: a group's app link is absolute and unsigned, and opening it asks for sign-in with WhatsApp or reuses a session). Butler sends the app's `say`, then its `intro`, word for word, in the group or a DM alike, and the intro only once.

## 1.11.12

- **Fewer lines while a trip is set up** (live 35871): one short line on Yes, then nothing until the ask-back. No promise that there will be no questions, no narrated steps in the group, and no "waiting for you" line after asking. Two trips' ask-backs may share one message.
- **A journey's arrival** comes from its event's end_date and end_time; with no end_time, the arrival day alone, never an invented time (live 35871: the train back was saved arriving at 00:00).

## 1.11.11

- **The Family Calendar posts its trip offers itself** (Family Calendar 3.3.0, live 35871: offer wakes in the long routine chat ended in NOTHING_NEW). Butler never sends an offer line. A family answer to a line it did not write is looked up with `trip_offers` and answered with `trip_offer_answer`, as before.

## 1.11.10

- **A trip is never handed to another agent** (live 35871: after `new_copy` was refused in the group, Butler delegated the trip setup to the Personal Assistant, which made blank copies and sent cold questionnaires). A trip's setup and a trip offer's Yes stay with Butler. A refused new copy is one plain line to the family saying what is needed, as the refusal says, and then Butler stops.

## 1.11.9

- **A trip's setup ends the Meal Planner way** (live 35895). Butler sends the app's `say` at once ("Give me a minute, I'm putting your trip together."), and the app posts the options itself. In a person's own chat, Butler also sends the trip's `intro` (its dashboard and link) right after it, never in the family group.
- **Another destination** (live 35895: "coastal Kerala instead"). A correction switches the same trip (`set_brief` with `replace: true`, then `set_route`). A comparison makes a second plan. When it is unclear, Butler asks once. A second plan is filled from memory, the household and the first plan as `known` and asked back once, never the whole questionnaire. Plans are compared side by side, and when one is picked Butler asks whether to remove the other.
- **Trains or flights is the family's call** (live 35895: the way there was trains and the way back flights, never asked). When the trip's options line asks "Fly both ways, or go by train both ways?", Butler saves the answer in `travel_modes` and finds again.
- **A trip's name follows its place and month only when Butler made it** (Trip Planner review TP-8): `set_trip_name` with `auto: true` when Butler named the trip from its place and month; without it for a name the family chose, which never changes.

## 1.11.8

- **Who's going comes from every booking:** a trip's `travellers` are everyone any of its bookings names, read from each event's notes, never one booking's list; each `add_booking` carries the names its own event lists (Task 6b sim: the Hyderabad flight named Gowri, the train back did not, and Butler asked back "2 adults, 1 child (6)").

## 1.11.7

- **Trip options through the app:** for a leg or a stay on the trip, Butler calls the trip app's `find { row_id, ask }` with the family's words; the app finds the options itself when the setup is done and when dates move. Options never come straight from the search tool, which is for questions not about the trip's rows (Trip Planner 0.6.0).

## 1.11.6

- **A trip asked for in chat** is a new Trip Planner at once (`member_choose_help` with `new_copy`), never a plan, card or mini app in the chat (Task 6 sim: "Plan a family trip to Coorg…" got a chat MiniApp and no Trip Planner).

## 1.11.5

- **Trips from the calendar:** on yes, until the trip's app is ready Butler only says its dashboard is coming and asks none of its questions (Task 6 sim: it asked who and from before the app, then the setup asked who again).
- **Trips from the calendar:** the route ends at home, where the way home arrives: a train back to a station in the home city (Yelahanka for Bengaluru) ends the route there, never as a stop of its own (Task 6 sim: the Hyderabad trip got a "Yelahanka" stop and an open leg after the train home).

## 1.11.4

- **A trip's Yes makes its own Trip Planner, set up in the chat where they said it** (Trip Planner 0.5.0). In "Trips from the calendar", Butler no longer asks the Flock Assistant for the app. It calls `member_choose_help { app: "trip-planner", new_copy: true, name }` with the trip's name, in this chat. A name already being made is refused, so no second copy is made. Once the app is ready, it reads `trip_offer_events` and calls `set_trip_name`, `set_route` and `set_brief`, with `known` naming every field taken from the offer or its memory, so the trip's setup asks those back. Then one `add_booking` per booking (rules unchanged), then the setup-focus block.
- A trip asked for in chat goes the same way, with no offer, and what they said is saved without `known`.
- Names and ages: from household facts, passed without `known`; found only in memory, passed with `known`. Once `who` is confirmed, each age is kept with `household_fact` (for example `children-ages`: "Agastya, 6 (Nov 2026)").

## 1.11.3

- Trips from the calendar, from the live run: the family's yes comes in the family chat, not the wake that asked, so Butler finds the offer's `offer_id` with Family Calendar's `trip_offers` (3.2.2). Butler asks for the Trip Planner with no sample trip and a customise step that has Butler fill it from the offer once it is live (nothing else woke Butler when the app went live). A cancelled booking is never added to the trip. A stop's nights in `set_route` count from the day the journey to it leaves (a night train's night counts to the stop), Trip Planner 0.4.3.

## 1.11.2

- **Gets its trip steps on an upgraded Butler.** No change to the SOUL text: this bump lets a Butler whose SOUL was edited, and that was upgraded to 1.11.1 before Flock's template upgrade added "Trips from the calendar" to the sections it brings in, receive that section on its next upgrade.

## 1.11.1

- **Names a trip the way a person would.** When the family says yes to a trip dashboard, Butler names the trip short and warm ("Eurotrip in summer", "Christmas in Varkala"; never a list of places), asks the Flock Assistant for "a Trip Planner called <the trip's name> …", and sets the same name in the trip app with `set_trip_name` (Trip Planner 0.4.1).
- Tasks, apps and schedules are unchanged.

## 1.11.0

- Each `add_booking` from the calendar passes the booking reference (PNR) as `ref` and the event's own `changed_at`, so the trip's calendar push never reads newer than the mail.
- **Offers a trip dashboard, and fills it from the calendar.** When the Family Calendar finds travel no trip covers, it wakes Butler with an offer line. Butler sends it exactly as it is, as plain text on WhatsApp (no link), once. On yes (`trip_offer_answer`), Butler asks the Flock Assistant for "a Trip Planner for <place>, <dates>, in this family group" the way the Europe trip was made; when the app exists it reads `trip_offer_events`, calls the trip app's `set_route` (start, legs, stops with nights, travellers) and one `add_booking` per booking (source `email`), and relays each reply line, an unlinked one included. On "Not now" or anything else it answers no and says nothing more. Needs Family Calendar 3.2.0 and the Trip Planner.
- Tasks, apps and schedules are unchanged.

## 1.10.1

- **"What I do" in the SOUL.** Asked what it can do, Butler answers in a few short WhatsApp-sized lines about the family's planning and remembering (calendar, meals and groceries, trips, the family group) and says private things go to the Personal Assistant.
- **Cards by where the message came from.** The messaging-formatting line no longer says "simple text formatting" for everything: anything substantial follows Flock's card guidance for the turn (Flock says on each turn where the person is reading). Still concise, numbered cart lists, no markdown tables.

## 1.10.0

- **Named Butler.** The template's name, the agent's default name, the catalog entry and its onboarding card say "Butler" (was "Family Butler"), so there is one butler, the family's, beside each person's Personal Assistant. The template's slug stays `family-butler`.
- **Works in a direct chat.** The family's setup now starts in a direct chat with Butler, before any group (Flock's Butler-first onboarding). The SOUL says so: in a direct chat it helps that one person; it is one agent, so private things belong with their Personal Assistant; a reminder is a TODO in the chat it was asked in.
- **Holds no one's own accounts.** Mail, personal calendars and WhatsApp are each with the person's Personal Assistant: Butler asks it for them (delegate, mode "request"), never says it checked an account, and never offers to connect or reconnect one.
- **No intro where Flock greets.** Flock's setup questions open the direct chat with the person who set the family up, and Flock welcomes the family group; the intro line now says "your family's butler" and drops "Tag me".
- Tasks, apps and schedules are unchanged.

## 1.9.0

- **The briefs come from the Family Calendar and go to the family group.** The template sets up the Family Calendar app (`family-calendar`, required) beside the Meal Planner, paired with Family Butler. Morning Briefing (8 AM) reads the calendar's `brief` operation with `{"kind":"morning"}`: today's events with their notes and who drops or picks up, anything cancelled or moved, new dates imported from email or school portals, the to-dos now showing, and the weather. Evening Reminder (9 PM) reads it with `{"kind":"evening"}`: tomorrow's events and the to-dos due tomorrow, and any change or new date since the morning (the call moves the calendar's mark, so nobody would hear of them otherwise). It replaces the calendar's per-event "evening before" reminder. Short, WhatsApp-style lines; when every list in the brief is empty the brief replies NOTHING_NEW and the family gets no message. Both post into the family group: Flock binds Family Butler's routines to the Family group (`deliverTo` stays null). Needs Family Calendar 3.0.0 (the `brief` operation).
- **google-calendar is gone** from the template's skills, its suggestions and the README; the briefs no longer read it.
- **The briefs run on Family Butler's own model.** Both tasks lose their `model` pin (was `claude-sonnet-4-6`), so Flock falls through to the agent's model (routine choice > agent pinned > agent tier); the agent's own `model` setting is unchanged. `thinkingLevel: "none"` stays.
- Task names and schedules are unchanged.
- **The briefs include the group's own TODOs.** Besides the calendar's brief, each brief reads the family group's open TODOs (`GET /api/internal/todos?upcoming=1`, from the brief's run, a thread of the group). Morning: those due today or overdue join the calendar's to-dos in "To do:", once each, at most 5 in all. Evening: those due tomorrow join "Due tomorrow:". With nothing in the brief and no such TODO, still NOTHING_NEW. A failed TODO read leaves them out; the brief still goes.
- **Reminders are group TODOs.** The `reminders` skill is gone; the `todos` skill is in its place. The SOUL's new Reminders section: "remind us about X" in the family group is a group TODO made from the group chat (`POST /api/internal/todos`), at the time asked; a day with no time is set for 9 am and the butler says so; no date at all, it asks once "When?". Never the Family Calendar for a reminder: the calendar is for events, and its to-dos come from its planning. README and SUGGESTIONS say the same. Needs Flock's group TODOs (feat/group-todos).
- **The morning brief's weather line says where the weather comes from.** A live 8 AM brief had no weather: the prompt asked for it but named no way to get it, and the `weather` skill SUGGESTIONS.json pointed at no longer exists (Flock removed its bundled weather MCP). The morning prompt now says: one WebSearch (every Flock agent has the tool; the template adds nothing) for today's weather in the city the family lives in, as the butler knows it from the family's chats and its memory, never guessed from the brief's timezone; no known city or nothing found, the line is left out without a word. The `weather` suggestion is gone.
- Installed Butlers keep their own tasks and apps until Flock applies the template to them again.
- **Needs Flock 0.25.0-beta.1** (`minFlockVersion`, was 0.15.0 in the template and 0.24.0-beta.1 in the catalog): group TODOs and
  the internal TODO route the briefs read are not in Flock 0.24.0.

## 1.8.0

- **Zepto and Swiggy Instamart through their official connections.** Their browser skills are gone from the template and its suggestions; the "Connect a grocery service" step counts the Zepto and Swiggy Instamart connections (`zepto-mcp`, `swiggy-instamart-mcp`) beside BigBasket and Blinkit.

## 1.7.0

- **Both lines together.** The `release/10-nov` slim persona (1.4.0) and the shared family assistant (1.5.0, 1.6.0) in one template. The role at the top and the group rules come from 1.5.0/1.6.0; its Groceries bullet now points at the Meal Planner app, as 1.4.0 does. The Cold-Start section that 1.5.0 kept is gone, as in 1.4.0. Example prompts are 1.4.0's generic ones plus "Plan a weekend outing for the family" and "Build us a chore chart".

## 1.6.0

- **No tag needed in the group.** Flock now wakes the butler on every message in a group where it is the only agent. The SOUL says: answer what's meant for you, tagged or not, and stay quiet when people are just talking to each other; with the group's "answers only when tagged" switch on, it is only woken when tagged or replied to. Whoever asked is the person it acts for (was: answers only when tagged or replied to).

## 1.5.0

- **The family's shared assistant, not only a grocery one.** The role at the top of the SOUL says the butler lives in the family group chat and anyone in the family can ask it there: it plans trips, birthdays, weekend outings and other family plans (search, compare, book after the asker's yes, set reminders), keeps shared lists, builds shared apps for the family (a grocery list, meal planner or chore chart) by delegating to the Flock Assistant with its delegate skill, does the groceries, and lists who is in the family with its family-members skill. It answers in the group only when tagged or replied to, and acts with the permissions of whoever tagged it. Before, it told a family planning a trip that trips were "outside my area".
- The first-interaction intro names the same jobs. Two starter prompts are added: "Plan a weekend outing for the family" and "Build us a chore chart".
- Building an app: a simple app from a template is built right away; anything bigger is built once the family says yes (was: every app waited for a yes).
- First interaction: in the family group chat Flock already posts the butler's welcome, so the butler sends no intro of its own there; the intro stays for a direct chat, once per chat.
- Skips 1.4.0, which is taken by the `release/10-nov` branch's tag.

## 1.4.0

- **A slim persona.** Any agent can be a butler; apps and skills bring the use cases. The SOUL keeps who the Family Butler is, its tone, the family it serves (several members), what it doesn't do, and its dietary, prompt-injection and allowlist lines, word for word (the dietary rule no longer names a memory file). It installs the Meal Planner app and points meal, grocery and price comparison work at it.
- **Moved to the Meal Planner app** (planner 2.0.6): its guide's Price comparison section (one delivery address, one background session per grocery service, the totals compared at that address, no order without a yes on that total), and the rule that the rows are the owner's (never delete or "tidy" rows the agent did not add). The SOUL's Meal Planner section is now one pointer line.
- **Left to each grocery service's own skill or connector:** selecting the address, emptying and filling the cart, reading the total with fees, checkout, order tracking and what to do when a service fails. The template's "Your Skills" section is gone.
- **Gone:** the address, comparing, cart, order-tracking, proactive-restock, error-recovery, item-normalization and dietary-while-shopping sections; every memory mention (Memory Usage, the memory files, curation); cold-start memory seeding (`coldStart` in flock.template.json); "Calls that don't need each other run together".
- SUGGESTIONS.json names the app `planner` (was `meal-planner`). The Grocery Stock Check and Weekly Summary tasks, which the template never defined, are gone from SUGGESTIONS.json, the README and the setup checklist. The example prompts no longer name one service's cart or orders.
- Installed Butlers keep their own SOUL until updated.

## 1.3.6

- Drops the "under 30 seconds" target: a price comparison runs one background session per service, so it usually takes longer. Slow or down services are still reported without waiting.

## 1.3.5

- Tools only: the butler uses each service's own tool (a connector's actions, or a website skill's functions through `run_skill`) or the service's website in the browser, never Flock's API, a script, `curl` or a local port.
- One delivery address for a comparison: the butler agrees one address with the family first, finds that same address (by the address itself, not its label) among every service's saved addresses, and passes its id wherever a connector action takes one, or selects it once where the connector selects per session; never "default". An address missing on some services is added after one owner yes that covers all of them, or those services are left out.
- One background session per service: each selects the agreed address, empties the cart, adds the items and reads the full total with every fee; the butler compares those totals. A cart read must be the cart itself, not the home page or suggestions.
- Checkout reads back the delivery address too. family-profile.md keeps the agreed address. Everything else is unchanged.

## 1.3.4

- Grocery services are used the way Flock now offers them: a service with a connector is its own tool, named for it, and its actions are used directly; a service without one is used through its skill. The `curl` call to skill-exec on a fixed port is gone.
- Calls that don't need each other run together: comparing prices searches every connected service in one step, instead of one service at a time. Only calls that share one service's website session still go one at a time.
- A step no action covers goes to the service's website in the browser (the service tool's open-in-browser action where it has one), not `authenticated-crawl`, and the family is told. "Re-login" became "reconnect it or sign in again".

## 1.3.3

- The "Meal Planner" section no longer sends the butler to the planner's `/api/_data` routes and TEMPLATE.md (Meal Planner 2 has neither for the agent): it uses the app's operations and reads its `guide` operation first. The owner-data rules (the rows are the owner's, write only when asked or approved, never delete or tidy rows it did not add, ask when a request only resembles the planner) stay word for word.

## 1.3.2

- Places grocery orders in chat: the butler follows each service skill's `checkout` and the `payments` skill (items and grand total read back, one yes, then pay) and hands off only where a skill has no checkout. The old "never place orders" rule is gone.

## 1.3.1

- The Meal Planner app is referenced as an app (`apps: [{ "slug": "planner" }]`, was `template`): the ten kit apps are marketplace apps from Flock 0.15.0. Needs Flock 0.15.0.

## 1.3.0

- Adds the optional Meal Planner app, made from the planner kit app.
