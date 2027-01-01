# Changelog

## 4.5.1-beta.1

Flock can look at the brief by itself, so a routine with nothing to say doesn't wake its agent.

- **`brief` takes `peek: true`:** the same answer, and nothing is marked as told. Without it, each call still moves the "since the last brief" mark on.
- `brief`, `get_events` and `trip_offers` say that they only look something up (`lookup` in `flock.app.json`). An older Flock ignores it.

## 4.5.0

Flock prepares the events now, so the app's own routines are gone (2026-12-25). Needs Flock 0.37.1-beta.9.

- **No routines.** "Reminders", "Plan what to do before events" and "Offer a trip dashboard" go away on the update. Flock does all three itself, for every group, with or without a calendar app. One that was switched off here is done by Flock.
- **Nothing asked before is lost.** A plan or a trip offer still open when the app updates can still be answered (`plan_done`, `trip_offer_answer`).
- The jobs the older version left with Flock are cancelled at the first start.

## 4.4.6-beta.1

The brief says every change, and only decided things go on the calendar (one shared event, 2026-12-24).

- **Anyone in the family changes an event** (owner, 24 Dec). Edit and Delete show for every member who can use the calendar, not only admins. An older Flock still refuses a member's change, in its own words.
- **Only Flock decides that two events are one** (owner, 25 Dec). `add_events` no longer compares titles, days, times and names to change, fold or cancel an event already there, and no longer folds events within a call. It adds what it is sent; Flock joins two that are one real thing, a few seconds later. An event is changed with Flock's `event_put` and its id. The answer has no `updated` count any more.
- **The brief tells more than cancellations.** Before, it was silent when a stay moved to new days, a flight got a new time, a passenger was taken off, or one session of a weekly class was called off. `changed` now holds one entry per event with what changed: `moved` (the days it was on and is on now), `new_time` (the old and the new time), `people_off` (who no longer goes) and `days_off` (the days of a repeating event that are off). The agent says each in one plain line: "Coorg stay moved to 28-30 Dec", "Delhi flight now leaves 9:45", "No guitar class this Saturday". A move of day used to be `status: "moved"` with `was`; it is now `status: "changed"` with `moved`.
- **A class that ends early is told.** When a repeating event gets a last day, or an earlier one, the brief says it once (`ends_on`): "Guitar class ends on 26 Dec". When that end is taken back, or moved later, the next brief says once that the class goes on (`goes_on`).
- **A detail filled in is not a change.** A last day, a time or an end time that was empty before is not told as moved or as a new time.
- **Two copies joined into one stay one event here too.** When Flock joins a family's own event with the booking for it, what the calendar keeps for the copy that goes now moves to the one kept: what the brief told of it, its plan and type, a waiting trip offer, and that a person here typed it. The brief says nothing of the join itself, but tells other days or another time than the family was last told. The person who typed the event can still change and delete it. A person written as "Imran" here and "Imran Khan" on the booking is told as off only when they are: Flock finds out whether the two names are one person, and the event says so. A booking joined with a typed event is still planned. A new family event joined into an older private booking is told as new. An event that left the group is not told, and never hides another on its day.
- Needs Flock 0.37.1 or later (`minFlockVersion`): the first that joins two events that are one, lets any member change an event and says who a short name is.
- **Decided, not discussed.** `add_events`, `import_events` and the guide say to add an event when it is booked or decided. Options still being compared, a choice still open, a suggestion nobody agreed to, a meal plan, a grocery order or a to-do are not events. A passing mention of a real dated thing is. The agent looks for the event first and changes it, never adds a second.
- **An item's own ref is not a booking reference.** `import_events` used to send each item's ref to Flock among its booking references, so a site's id, a message's time or Flock's own event id sat beside a PNR on the event, and two events could look like different bookings. Now only `match` carries booking references. The item's own ref stays what a re-send or a correction finds the event by, and an item from Flock's own delivery names its event by `event_id`.
- **Flock not answering for one event** makes the brief say so, as when it does not answer at all, and the next brief tells everything. Nothing is lost or told twice.
- What the last brief saw is kept as before (`brief_seen`), now with each event's days, times, people, skipped days and last day. The first brief after the update tells a move of day as before and starts telling the rest from the next one.
- **Two events are never the same because their titles are alike.** On a Flock without its own event store, `import_events` used to join two items on one day whose titles shared words, and a cancellation could take off an event by its title. Now only the source's own ref or a shared booking reference does.

## 4.4.5
- The email tip says the calendar keeps getting updates from email and that it can be switched off (owner, 24 Dec).

## 4.4.4
- **Icon:** a calendar with the Family house on it, so it reads as the family's shared calendar and no longer matches Flock's plain calendar picture (owner 2026-12-23).

## 4.4.3
- Release of the betas below as a plain version.

## 4.4.3-beta.3

The setup hands the agent what it needs to know, never words to send (owner 2026-12-21).

- **Setup:** `status` says what the setup needs to know and why, and the agent asks in its own words. The promise a yes is given on stays exact, word for word; a question that never had one has none. The `calendar-setup` skill no longer repeats the questions `status` gives. How the school app's job ended is told from facts, with the reason when it failed. What was asked is kept by item, as before, never by text.
- **The school app's daily routine** decides which of the new items are worth telling the family.

## 4.4.3-beta.2

The calendar hands the agent facts, never words to send (owner 2026-12-21: "Apps should not force a content ever"). Names, dates, times and links are never changed.

- **Reminders** wake the agent with whose, what, when, where and the notes of each event due, no longer a finished line to pass on. Every reminder is still told; only the words are the agent's.
- **Trip offers** go to the agent as facts (`offers: [{ offer_id, first_date, last_date, events }]`), in a wake of the `trip-offer` routine that says the offer is new and nobody has been told of it. Whether to offer it is the agent's. The app posts nothing itself: `chat.say` is gone from the app, with its hourly retry, and so is the code that named a trip for the line.
- **An offer handed over is `handed`, not `asked`:** the app knows only that the agent was given it. A wake that failed leaves it due. `trip_offers` answers each offer's dates and travel in place of `line`; `trip_offer_events` drops `line`.
- Going back to 4.4.2: an offer still waiting is not posted there until its travel changes (its line is empty; Flock takes none), and one handed over is not in its `trip_offers` list. Both show again on this version.

## 4.4.3-beta.1

- **A cancelled event is told in the next brief, once** (owner 2026-12-21), whatever day it is on and whoever cancelled it (a mail, a chat, Flock). Before, one on another day was told only when this calendar's own import cancelled it, and one on the brief's day was listed among the events. It is now in `changed` only; one no brief ever saw is not told. One told as cancelled that is on again is in the next brief's `changed` once, as `on_again`.

## 4.4.2
- Release of the betas below as a plain version.

## 4.4.2-beta.1

- **The app starts up when Flock boots it (owner 2026-12-19).** The manifest now declares `lifecycle.initialize`. Without it Flock never ran the app's `initialize`, so the app never registered for saved events: plan-prep ran only at its 06:20 catch-up, and a trip offer came a day late or not at all.

The school app is the Flock Assistant's job to finish (owner 2026-12-18): "it should mark it success only when it is able to use the portal", and "Flock assistant should do this right and not Flock". Needs a Flock with the setup's hand-back (`agentInterface.setup.handBack`) and the status's `waiting`.

- **The Butler marks nothing done for the school app.** Handing it over (`setup_answered { item: "school_app" }`) records the hand-off only. `school_sign_in` is gone: the app refuses it, so a "they signed in" can no longer finish the school step.
- **The Flock Assistant reports how the job ended** with the new `school_portal_result { result: connected | failed | dropped, proof?, routine_id?, why? }`, the setup's hand-back, at the end of the job. Only the Flock Assistant's call is taken (Flock names the caller); `connected` needs `proof`, one item its reader itself read from the school app, and the routine's id; `failed` needs `why`. The brief it is handed says so, and no longer asks it to end its report with "run it once now": the app starts that first run through the Butler once it hears "connected".
- **The setup carries on while the job runs.** The activities come right after the hand-off; the school's WhatsApp groups (and, on the old order, Gmail) come after the activities while the job runs, so their connect never moves the chat while the school's sign-in link is out.
- **Never "all set" without a result.** Everything asked and no report yet: the Butler closes with "Your family calendar is ready. <App> isn't connected yet: I'll tell you here as soon as it is." (`setup_answered { item: "school_wait" }`), then `status` answers `waiting: true`, not done, and Flock sends no nudge for it.
- **The result is told once,** whenever it comes: "<App> is connected: I'll check it every day at 4 pm and put anything new on the calendar." (and its first run is started), "I couldn't connect <App>, so its updates won't come to the calendar.", or "<App> is left out, as you said: its updates won't come to the calendar." (`setup_answered { item: "school_result" }`). Then the setup closes. A changed later report is told again.
- A Home handed over on an earlier version (school app answered, no job kept) waits for the report the same way.
- **School and classes only in a home with a child** (owner 2026-12-19). The setup asks how the school sends updates, the school app, the WhatsApp groups and the classes only when the household facts Flock gives have a child (none known counts as none). A home with no child is asked only its email ("Connect your email and I'll pull reminders and important updates from it into the family calendar. ..."), and the setup is done once that is answered or left; a joiner there is asked only their email. A setup already on the school's questions carries on with them. The offer has words for a home with no child: `labelNoKids` "Reminders and important updates from your email" and `tipNoKids` "Btw, connect your email and I'll pull reminders and important updates into one family calendar. Want that?". Flock offers those to a home with no child only once it reads `labelNoKids`; an older Flock keeps offering the job only to homes with children (`when: "kids"`).

- The menu offer (`agentInterface.offer`) has a `tip`: the line Flock's guide says once, word for word, to offer this app ("Btw, school circulars, PTMs and activity classes are easy to miss. ..."), with `"when": "kids"`: offered only to a home with children. No other change.

## 4.4.1

- Needs Flock 0.34.0-beta.1 or later (`minFlockVersion`), the first build with the component library it uses; 0.34.0 left every 0.34.0 beta unable to use it. No other change.

- The Events page says where each event is and where it came from ("from Shiva's email", or who added it) under its title again, as 4.4.0 did.
- In an opened event, a new start takes the end along and keeps the event's length, so an event can be moved one time at a time (the start, then the end). A start too late for the end to follow on the same day is refused as before.
- Not customizable: every copy runs exactly this code, so updates always apply in full. Its title, labels, settings, routines and data stay yours.
- Built with Flock's component library 1.14.3: a view grouped by a date that holds a time groups each row by its day here. Nothing to change in a customized copy.
- Built with Flock's component library 1.14.2: Escape closes a small menu or picker also while focus is still on the button that opened it. Nothing to change in a customized copy.
- Built with Flock's component library 1.14.1: Escape closes the small menus and pickers, a failed save takes back only its own change, number cells read 1.5k, 2L and 1.2cr, an edit that moves a row out of a view says so with Undo, and on phones only the first column stays pinned. Needs Flock 0.34.0 or later (`minFlockVersion`).
- Flock now refuses every change on this app's own routes from someone who may only look, so writes here need the "data" level like the list's rows do. Nothing to change in a customized copy.
- The Events page is a list: each event's title, with when, its time and who under it, and its open to-dos at the right. It was a table that hid Where on phones. Search and Add stay.
- An event opens on its own, from the Week or the Events page: a window on a computer, a full page with Back on a phone. Each field changes in place and saves at once, checked as the Add form checks it (a bad time or an end before the start is said and nothing is saved); where it came from and its to-dos sit under the fields, and Delete asks first. It no longer opens a form under its row. A family member opens the same way from the family list.
- Changing and deleting follow both the family role (a member may add events but not change one) and the person's level in the app: someone who may only look sees no Add and opens events read-only.
- Needs the component library with `RecordView` and `useAccess` (1.14.0).
- For a customized copy: take `src/pages/EventRecord.tsx`, `src/pages/useEventWrites.ts`, `EVENT_COLUMNS`, `MEMBER_COLUMNS` and the two `defineTableFields` calls in `src/pages/shared.ts`, and `changeEvent` in `src/pages/dates.ts`. In `EventsPage.tsx` replace the `Table` (and its `expanded` editor) with the `RowList`, and open the picked event with `EventRecord`; in `WeekPage.tsx` the Schedule's `expanded` is only the Add form now, and a tapped event opens in `EventRecord`; in `FamilyList.tsx` the member's form under the row becomes a `RecordView`. `EventEditor` only adds now (no `event`, `role` or `onRemove`). Hide Add where `useAccess().mayEdit` is false. Any `phone: "hide"` goes.

## 4.4.0-beta.3

- The family list follows the kit's layout rules: it is a plain section (no box around its own panels), and the New member form sits in its panel without a second card.

## 4.4.0-beta.2

- Flock no longer holds a data change for approval: the 2.x and 1.x data is carried over at every writable start. Needs Flock 0.32.0-beta.5 or later (the kit without approvals).
- `ARCHITECTURE.md`: the app's own schema decides about its data; a removed or renamed table or column goes at the next start (no approval step any more), so settle the shape before real rows exist.
- Tests no longer pass `approvals` or read drift `changes`.

## 4.4.0-beta.1

An event Flock sends is kept as that same event. Same Flock as 4.3.1-beta.1 (0.32.0-beta.1 or later).

- **No second copy of a relayed event.** `import_events` items take `event_id`: the id Flock puts on each line of its Calendar updates. The calendar writes the item onto that store event, so an event with no booking reference (a birthday party told in a chat) no longer turns into two rows when the Butler relays it.
- **An event with no booking ref needs no ref of its own.** An item with `event_id` and no `ref` uses the id as its ref, so it is kept rather than refused (a live check found the Butler often leaves the ref out for such events).
- **A wrong id changes nothing else.** The id is used only when that event is on the item's day (any day of a stay); otherwise, or when the store does not hold it, or on a Flock that takes no event id, the item is matched by the store's own rules, as before.

## 4.3.1-beta.1

Reminders, plans and trip offers happen when things change, not on a clock. Needs Flock 0.32.0-beta.1 or later.

- **A reminder goes at its time.** Each event's reminder is set with Flock for the moment it is due, and set again when the event moves or is deleted. A reminder Flock sends a little late still goes. Once a day the calendar gets the next day's reminders ready.
- **New events are planned as they arrive.** When mail, a school portal or the Butler adds or moves an event, the calendar works out what the family must do before it then, or right after the plan it is already waiting on. Once a day it catches up on anything missed.
- **A trip offer goes right after the plan.** The offer line is posted as soon as the plan marks it, not at the next hour.
- **Open pages update on their own.** The Week and Events pages show an event another source saved straight away, with no reloading every minute.
- **The routines start with the first event, wherever it comes from.** Flock tells the calendar when an event is saved, so it no longer checks every 15 minutes.
- **Off means off.** When the owner turns a routine off or pauses it, the calendar drops the reminders, plans or offers it had lined up for it.

## 4.3.0

A second person's setup comes from the calendar itself. Needs Flock 0.29.1 or later.

- **A person who joins the family group is asked their own setup, one question at a time.** Flock tells the calendar who a call is for (its own headers: the person, the joiner role, and which private setup is under way); `status` then gives that person's focus: their email ("… Your Personal Assistant connects it with you privately. Shall I?"), a wait while it is connected, the kids' school and class WhatsApp groups, a wait, then done (with one read of the WhatsApp groups when they shared chats). Each question is optional, the second is asked even after a no, and they are asked by name. They are never asked the household's questions.
- **Kept per person.** A joiner's answers live under `setup:joiner:<personId>`; two people joining never mix, and the household's own setup is untouched. For a joiner, `setup_answered` takes only `email` and `whatsapp`, and `school_updates` is refused.
- **The manifest's `setupJoiner` question is gone**, replaced by `agentInterface.setup.joiner: { tools: ["status", "setup_answered"] }`.
- **The owner's setup is unchanged.** A call without the joiner role runs exactly as before.

## 4.2.1

- **An update from 2.x keeps every event.** The `imported` field that 3.0 added to events now carries its default as SQL (`0`): the schema tool read the plain `0` as "no default" and would have emptied the events table when an older calendar updated. Existing events get `imported` 0, as before. Same Flock as 4.2.0 (0.29.0 or later).

## 4.2.0

Skipped days, a series end, and who may change an event. Needs a Flock that has them (0.29.0 or later); on an older one nothing changes.

- **A day skipped from a repeating event is left out.** Flock's event store can skip one day of a series (`skipDates`); the Week and Events pages, the brief, the widget and reminders no longer show it.
- **A series that has ended stops.** A repeating event with a last day (`repeatUntil`) has no days after it, and leaves "coming up" once that day is past.
- **Delete and Undo say who.** The form sends the person deleting or restoring (`byPerson`; the owner by their sign-in name). Flock answers a non-admin with "Only an admin of the group can change or delete its events.", and the page shows those words.
- **Members can add, not change.** The owner and admins keep Edit and Delete; a member sees neither on an existing event. Flock refuses a member's change anyway.
- **Routines start at the first event (from 4.1.0-beta.1).** Included from the earlier release below.

## 4.1.0-beta.1

- **The routines start at the calendar's first real event.** Reminders, the plan and the trip offer are made off and waiting (`startsWhen` in the manifest, Flock 0.29.0+), and the calendar starts them once it holds one event that is saved, not a sample and not cancelled. After that the owner's own switch stays theirs.
- **An event in Flock's event store counts, whoever put it there.** The Butler's `event_put`, mail and trips write the store, not the app: the calendar notes each live store event it reads (pages, widget, `get_events`, brief) or a person adds, and until the first one it reads the store itself at start and every 15 minutes, so a first event the Butler added starts the routines even if no one opens the calendar.

## 4.0.0

The Group Calendar: the family's events live in Flock's central event store, where every calendar reads from, on a Flock that has the store (platform.events). On an older Flock it runs exactly as 3.6.

- **One record per event, from every source.** The calendar shows its group's events from the mail, the trip, the forms and the agents, from the store (`events.list`). A booking the trip and the mail both describe is one event: the store merges it by its booking reference, not the app.
- **On an older Flock, the same booking from the trip and from mail is one event, whichever comes first** (from 3.6.5, never released alone): an incoming item's own ref counts as an identifier too.
- **Every write goes to the store.** `import_events`, `add_events` and the add and edit forms write through `events.put` as the calendar's own source; Delete cancels the event (Undo brings it back). An event another source wrote says where it came from and is changed in the chat, not the form. Members, colours, pages and the setup stay in the app.
- **Reads come from the store.** The Week and Events pages, the schedule widget, the brief and `get_events` read the store. An event's to-dos are its steps on the store event; a tick on the page closes the step and its Home to-do.
- **Cancelled events still show, struck through.** The Week and Events pages and the brief ask the store for cancelled events too (`events.list` with `includeCancelled: true`) and show them on their day, struck through, as 3.6 did. `get_events` and the schedule widget leave them out, as before. A Flock that does not answer cancelled events simply shows none.
- **The brief still says what moved.** It keeps the day it last saw each event on, and names an event now on another day as moved, with the day it was on. A new time on the same day is not a move, as in 3.6.
- **Moved over on the first start.** The events, their sources and their to-dos go into the store once, under the family group: an open to-do is taken over in place (no new card), a done or withdrawn one comes across closed, so it is never proposed again. Plan marks, plan types and trip offers follow. The old tables stay, read-only, for this version. Until the move is done the pages read the old tables, then switch to the store by themselves.
- **No double prep.** The Reminders, plan and trip offer routines stop as soon as Flock preps the group itself. Until then they run as before, over the store's events.

## 3.6.5-beta.1

- Test release for the host app build check on staging. No changes for families.

## 3.6.4

- **A trip offer names the trip's town, not a station.** It said "Your train to Varkalasivagiri on 25 Dec"; it now says "Your train to Varkala": a stay's address first, else where its journeys go, never home ("SMVT Bengaluru (SMVB)" is Bengaluru). With no town known, it reads as before.
- **A place the trip dropped and brought back is back on the calendar.** A cancelled event is reopened when the source that cancelled it sends the same ref again with `cancelled: false`. A cancellation by another source (the mail that cancelled the booking) still wins, and a plain re-send never undoes a cancellation.
- **A booking the trip sends joins the same booking read from mail.** The trip's onward train (PNR 4560634299 in its match) stayed a second event beside the one from mail, because the mail's PNR was its ref, not in its match list. A source's ref now counts as an identifier too.
- **The brief's "new" leaves out an event already over.** The 9 pm brief on 6 Dec named a train added for 5 Dec that had arrived at 09:35 that morning. An event whose end (its last day at its end time, the end of that day when it has none, the next morning for an overnight one-date event) is before now is no longer listed as new.

## 3.6.3

- **A class both kids go to is one event.** Told a class was for "both" kids, the setup put it on once per kid, so every such class showed twice and was reminded twice. `add_events` now takes `who` as a list of names (or "Agastya and Amudha"), and an event shared by several people is one row naming them all ("Agastya, Amudha"). The same class sent once per kid in one call is kept once; one sent again for both folds the rows an earlier run made per kid into one, and one kid sent again doubles nothing. Different times or places stay separate events.
- The setup, the agent guide and the reminder wake say so; the Week and Events pages show both names, in the first one's colour.
- **A trip or stay over several days reads right on each day.** The Week page showed every day with the event's own times ("1:00 pm to 11:00 am" on each day of a stay). Now its first day says "From 1:00 pm", the days between "All day", and its last day "Until 11:00 am"; an overnight train reads "From 3:49 pm", then "Until 8:30 am" the next morning. Later days sit at the top of their day.

## 3.6.2

- **Email is offered first.** The setup now opens with: "Connect your email and I'll only send family updates to the group: school, classes, trips and family plans. Nothing else from your mail is shared. Shall I connect it?" A yes connects it privately through their Personal Assistant, as before. A no or later is kept, with one line that they can say "connect my email" any time. Already connected: one line, and on to the next question.
- **The school question no longer offers email:** "How does the school send updates: a WhatsApp group or a school app?" If they still say email, it is kept and nothing more is asked.
- **Email is never asked twice.** Neither the school's sign-ins nor the classes' updates ask for Gmail again once the email question was answered or left. A setup already part-way through on the old order keeps its old Gmail question.
- **The family-group joiner question says the same:** email first, with the same promise, then the school and class WhatsApp groups.

## 3.6.2-beta.1

- **No hourly nudges on weekly classes.** The setup told Butler to add every class with a reminder an hour before, so each weekly class sent a message on top of the 8 am and 9 pm briefs. Now classes go on with no reminder, like any weekly or daily event; the briefs already name them. A one-off event still gets its nudge.
- **Steps reach Flock again.** A step like check-in, a cab to the airport or station, or a PNR check was sent without the event's key, so Flock turned it down and the step never showed. Each step now carries its event's key (`<app id>:<event id>`).
- **The evening brief has no to-dos.** `brief` with `{ kind: "evening" }` now answers `todos_due` empty: a to-do is its own reminder. The morning brief's to-dos are unchanged.

## 3.6.1

Butler's own notes now hold only its personality (Butler 1.13.0), so the calendar says these itself:

- **A reminder is a to-do, not an event.** "Remind us" becomes a to-do in the chat it was asked in, never a calendar event.
- **A trip asked for in chat** becomes a new Trip Planner at once, never a plan, a card or a mini app in the chat.
- **The trip offer steps are up to date.** The guide said Butler sends each offer line itself after a wake. The calendar has posted its own offer lines since 3.3.0. Now the guide, `trip_offers` and `trip_offer_answer` say so: never send an offer line yourself, find the offer an answer is to with `trip_offers`, and answer it with `trip_offer_answer`.

## 3.6.0

Release of 3.6.0-beta.1 (owner-tested 2026-12-03).

### 3.6.0-beta.1

- **A question for someone who joins the family group** (owner 2026-12-03). Flock says who set up Family Calendar there and
  what it is for, then asks the calendar's one `setupJoiner` question, plain, with no link: shall family updates from their
  email and the kids' school and class WhatsApp groups land here too. Only school, class and family dates and to-dos come to
  the calendar, never the rest of their mail or chats. A yes has their own Personal Assistant connect Gmail and WhatsApp
  privately (`{ do: "connect_private", services: ["gmail", "whatsapp"] }`); a no asks nothing more. The owner's setup is
  unchanged.
- 3.5.3 (not tagged) gave the family group a `family.joinLine`.

## 3.5.2

- The setup status says when the calendar is `usable` (its first real event is on it) and gives `share_with`, so Flock can offer to share it "so you both get reminders from the family calendar".

## 3.5.1

- To-dos are published as prepared: the agent already decided each step, its due day and why, so Flock shows them on Home at once and no Personal Assistant sorts them again.

## 3.5.0

- A class named without its time is not added yet: the setup asks once for the missing times, so each class gets its hour-before reminder.
- The first read runs straight away: the school app's hand-off asks the Flock Assistant to end its report with the routine's id and "run it once now", and the setup has the agent start it; once the WhatsApp chats are shared, the setup has the agent start the WhatsApp read once.
- **The calendar has a setup** (owner 2026-11-30). Picked in the Butler's opening, it asks one question at a time: how the school sends updates (a WhatsApp group, a school app or email), then classes and activities outside school (whose, the day and the time), which go on the calendar weekly with a reminder an hour before unless they say otherwise.
  - `agentInterface.setup` names `status`, the new `calendar-setup` skill and its tools.
  - New operations: `status { person? }` answers `{ done, focus }`; `school_updates { channels: whatsapp | app | email, app?, app_url?, words?, check_time?, whatsapp_for? }` saves how the school sends updates; `setup_answered { item: updates | school_app | whatsapp | email | activities, skipped? }` closes a question.
  - **WhatsApp and Gmail are asked, not told** (owner, live run 6): after the school app, "Shall I connect your WhatsApp now, so I can read the activity groups?" (the groups as they said: school, activities or both), then "Shall I connect your Gmail now?". A yes starts the existing private connect through their Personal Assistant (`whatsapp_groups` connect, Flock's `connect_email`); a no is skipped, with one line on how to do it later.
  - **A school app is handed to the Flock Assistant**, the usual way (`delegate` to flock-helper), with the brief of Flock's own "Kids' school" job: its plan writes the skill that reads the site and a routine on the calendar's agent, and its sign-in link is the one link. The calendar asks no sign-in of its own.
  - **The setup never asks which school app** (owner, live run 7): the first question is "How does the school send updates: a WhatsApp group, a school app or email?", and a school app is named from its address (tcis.myclassboard.com is MyClassBoard; an unknown one by its host).
  - **The setup asks the school app's web address itself** ("What's the web address you sign in to for the school app? The page you sign in on.", saved as `app_url`, https:// added when left out) before the time, so the brief always carries it and the plan asks the family nothing (owner, live run 6: the plan's own address question came while the activities question was open).
  - **The person picks when the school app is read**: "What time should I check the school app every day? I'd suggest 4 pm." (a plain ok is 4 pm; `school_updates { check_time }`). The brief asks for one routine a day at that time, in the family's time zone; a later change is that routine's schedule, changed the usual way (the skill says how).
  - **That routine posts one short summary** after writing, in the family group (the person's chat with Butler while there is no group): first anything due or happening tomorrow, then what's new from school, then the homework with the day each is due. Nothing new: NOTHING_NEW, nothing posted.
  - **The school app's files are always read** (owner, live run 8: the reader listed only attachment names): the brief asks for a reader that downloads every attachment of an announcement, circular, diary entry or homework item and reads it (PDF with pdftotext, .pptx/.docx unzipped, images looked at), takes homework, dates, events, fees and notes from its content, keeps the item's ref, and puts what the files said in the daily summary.
  - **How a portal's files are got** (owner, live run 9: the download step failed in the portal's file viewer and the Flock Assistant read the PDFs itself, then ended its plan without changing the reader): the brief says to take the attachment link's href and fetch it with the saved sign-in, skip and note a missing file, prove it on one attachment, write it into the reader and stop; the plan never reads or relays the family's files. The calendar-setup skill says a dry run is Butler running the reader itself, never a delegation, and never to say the reader "is being updated" without an open plan step.
  - **One sign-in finishes before the next** (owner, live run 10: the WhatsApp connect moved the chat while the school's sign-in link was out): after the hand-off the setup waits on `school_sign_in`, sending nothing new and resending the link itself when asked; a skip gives one line with the link for later. Then WhatsApp, Gmail, activities.
  - **Grouped by topic** (owner, round 11): the school's updates (through its sign-in), then activities, then connecting WhatsApp and Gmail. After a yes to WhatsApp the setup waits on `whatsapp_shared` until their Personal Assistant has shared the chats or they say later; it is never done while that is open.
  - **The school's login comes first, then the activities' own** (owner 2026-12-01): right after the school's updates comes all it takes to read them: the school app's sign-in, then WhatsApp when the school's groups are on it, then Gmail when the school emails, one at a time. Then activities, then, only when they named some and it isn't known already, "How do the classes send you updates: a WhatsApp group, an app or email?" (`setup_answered { item: "activities_updates", via, words }`): WhatsApp or Gmail is connected then unless already asked (WhatsApp already connected: one line to tell their Personal Assistant which activity groups to share too); an activities app is kept as their words. No activities: `setup_answered { item: "activities", skipped: true }`, and nothing more is asked.
  - **That routine writes through `import_events`** under one source per app (`school-app:<app>`) and each item's own id on the site as its ref, so a re-read updates instead of doubling: homework as a deadline with its to-do, a fee as a deadline, circulars and school events as events with notes. The calendar's reminders and briefs then tell the family.
  - **Flock's WhatsApp-groups routine writes the same way**, under `whatsapp:<chat>` with each message's time and sender as its ref. For either routine, a correction keeps the earlier item's ref (`cancelled: true` when called off), so it moves or calls off the event instead of adding a second. `import_events` now says so.
  - The kids' names and ages come from the household facts (the sign-up page) and are never asked.
- **The offer reads "Reminders for the kids' school and activities"**, still second.

## 3.4.0

From live run 5 on 35871.

- **A booking's passengers stay on its event.** An import item may carry `travellers` (the passengers its ticket names), and the event keeps them.
  - A trip's push never replaces an email's travellers.
  - `trip_offer_events` shows them.
  - A new read operation, `get_booking_travellers { refs }`, answers them for a booking reference, so the trip app takes its bookings' travellers from the ticket, never a guess.
- **`trip_offer_answer` yes says the next step**: "Now make its trip app: member_choose_help { app: "trip-planner", new_copy: true, name: "<trip name>" } in this chat. Say nothing about it until the app's setup asks." Before, Butler said the trips were "being set up" and made nothing for 13 minutes.

## 3.3.1

- **A trip's push never replaces the details an email gave an event** (live 35871: the train back's notes became "Part of Christmas in Varkala"). Its title, notes, place and who are filled only when empty; the trip's own line is added beside the email's notes, and its source sits beside the email's. When the event happens still follows the latest change.
- **An overnight journey keeps its arrival time.** An end before the start is dropped only on a one-day event: 15:49 on 29 Dec to 06:30 on 30 Dec is kept. `trip_offer_events` then gives the real arrival.

## 3.3.0

- **The calendar posts its trip offers itself** (live 35871: three trip-offer wakes in the long routine chat ended in NOTHING_NEW, so no offer went out).
  - The trip-offer routine now posts each offer's exact line, plain and with no link, in the app's own chat (the family group), through `platform.chat.say`. The manifest declares `"chat": { "say": true, "placement": "side" }`.
  - It never wakes Butler. Butler sees the line in its chat and takes the family's answer through `trip_offers` and `trip_offer_answer` as before.
  - **An offer is marked asked only when chat.say takes its line**, which closes the parked "mark asked only on delivery" gap.
  - A line chat.say refuses (its 10-an-hour and 30-a-day limits, not plain, an older Flock with no chat.say) leaves the offer due for the next hourly run, logged.
  - The routine's prompt is gone.

## 3.2.4

- **A reopened trip offer is sent again** (live 35871). The trip-offer wake reuses its routine chat. Butler saw the old offer line there, answered NOTHING_NEW, and the offer was still marked asked. The prompt now says to send the line of every offer in this wake, even when an older line in the chat looks the same.
- **The trip-offer routine posts every run.** The manifest routine declares `"postWhen": "always"`: a run is only woken when there is an offer, so Flock adds no NOTHING_NEW line to it. An older Flock ignores the field and keeps `if_new`.
- **Known gap, parked: mark asked only on delivery.** An offer is still marked asked once the wake went (routines.ts `tripOfferRoutine`), not when its line reached the family.

## 3.2.3

- `import_events`: a booking matched only by its title and time never joins a cancelled event. A new booking after a cancellation (a new ref and PNR, same title and day) is a new active event with its own reminder and prep. Task 6b sim: a 21:15 train to Varkala booked after the 22:00 one was cancelled was merged into the cancelled event, so it showed nowhere.

## 3.2.2

- `trip_offers {}`: the offers the family was asked about (asked or yes), each with its `offer_id`, line and dates, so an answer given in the family group (not in the wake that asked) finds its offer. Live: Butler sent the offers from the routine's own run, then could not answer them from the group.
- `trip_offer_events` also gives the trip's active travel that came after the ask (within the grouping days of the offer's dates, in no offer and no trip): the train back, a stay booked later. A cancelled booking is never in it.

## 3.2.1

- **Plan-prep never posts.** Its run ends with exactly `NOTHING_NEW` (Flock's quiet reply), so no "Planned 1 event: ..." line reaches the family's chat; the steps reach the to-do list on their own. Trip-offer's reply is only its offer lines and their answers, never a word about the run.

## 3.2.0

Needs Flock 0.19.0 or later.

- `trip_offer_events` gives each event's `changed_at` (zoned, or null) for the trip app's `add_booking`.
- **The latest change wins on a booking both sides know.** An `import_events` item may say when its change happened (`changed_at`, an ISO date and time with its time zone: an email's own sent time, the trip app's own update time for a booking it changed); one that is not a real date and time with a zone is refused, saying so. For an event matched by a shared identifier (the same PNR or booking number from the mail and from the trip app), the item whose `changed_at` is later than the event's changes its fields, from either side, judged by when the change happened, not when it was read: an older mail read again does not move a flight the trip app moved since. An event with no `changed_at` yet counts as oldest; once it has one, an item without `changed_at` counts as oldest and only fills what is empty (the same mail read again does not undo a move the trip app made). Without `changed_at`, or for an event matched only by its title, the rule is as before: its own source changes it, another only fills what is empty. A cancel still lands from either side, and a cancelled event never comes back. A moved event is offered to plan-prep again. Sources named `trip:<app id>` are taken like any other.
- **A trip dashboard is offered once for travel no trip covers.** After plan-prep types an event `journey` or `stay`, one that has no `trip:` source and none of whose days fall within one trip's pushed events' dates, a day either side, is marked as an offer (the internal `trip_offers` table). Travel within 3 days of each other (out, stay, back) is one offer; a lone flight or train is offered too; an occasion never. A new hourly routine, `trip-offer` (at :35, after plan-prep), wakes the agent with each offer's line ("Your flight to Goa on 14 Jan is on the calendar. Want a trip dashboard for it?") to send as plain text with Yes / Not now. An offer is asked once: answered or not, it is never asked again, and travel already in an offer is never offered again. Two new operations: `trip_offer_answer { offer_id, answer: yes | no }` stores the answer once, and `trip_offer_events { offer_id }` reads the offer's events (times, places, sources with their booking and flight numbers) to build the trip from. Travel within 3 days of an existing offer is that trip: it joins the offer while it is not yet sent, and makes no second offer once the family was asked. Before a wake each offer is checked again: travel a trip push now covers, or that was cancelled or removed, is dropped from it, and an offer left with none is withdrawn (`void`) and never sent. Plan-prep itself still never asks.

## 3.1.3

- **Butler's menu line.** The Butler offers the calendar as "Keeping the family's calendar and reminders", second in its
  list of what it can help with (`agentInterface.offer`).

## 3.1.2

Needs Flock 0.19.0 or later.

- **The sample family stays on the page.** The example events the calendar opens with (a school run, a dentist visit, a
  birthday) are no longer read by other apps or agents, nor sent as reminders or in the morning and evening brief. Meal
  Planner no longer asks about events that are not yours. They stay on the page, marked as samples, until you clear them.

## 3.1.1

Needs Flock 0.19.0 or later.

- **A weekly routine is not nudged.** A new timed event that repeats every week or every day (school, office, a class and its drops and pick-ups) gets no reminder unless the call (or the event form) asks for one: it is only on the calendar. A one-off, monthly or yearly timed event is still nudged 30 minutes before unless it says otherwise, and a due date a week before. The agent guide no longer asks the agent to tell the family what each of them is nudged about; it says never to promise a nudge before school, office or a class. Events already on the calendar keep the reminder they have.

## 3.1.0

Needs Flock 0.19.0 or later.

- **Reading the calendar between two days** (`get_events { from, to }`, at most 62 days): for other apps and agents working out who is home or away over a stretch (Meal Planner plans its meals around it). A repeating event is an entry per day it falls on in the range, on the same days the Week page shows (the first Sunday of a month, a 29 February birthday on the 28th); a trip is one entry with its own first and last day when any of its days is in the range; cancelled events are left out; a due date comes with `kind: "deadline"`. Each entry: `id, title, date, end_date?, repeat, kind, start_time?, end_time?, who?, notes?`. Read only; a bad day, a range backwards or longer than 62 days is refused, saying which.

## 3.0.0

Needs Flock 0.19.0 or later.

- **The calendar holds events; to-dos come with them.** There is no Reminders page or reminders table any more. A due date (the school fee by the 10th, a form by Friday) is an event of kind *deadline* on that day. What someone must do before an event (pay the fee, buy the costume, sign the form) is a to-do tied to that event, on the family's to-do list in Flock, hidden until a few days before it is due. Each event shows its to-do count; a tap lists them and a tick settles one: on a Flock whose app SDK has `tasks.complete` (0.5.0) it is marked done on the family's list as the person who ticked it (one someone had already done says who), and on an older Flock it is taken off the list.
- **Events from the family's email and other sources** (`import_events`, called by Flock's own harvest): each comes in with where it came from ("from Shiva's email"). The same thing seen in two people's mail, or from two sources, is one event with two sources; when the app is not sure two items are the same, it keeps both. A re-send changes nothing. A source that calls an event off marks it cancelled: it stays on its day, struck through, and its open to-dos are taken off the list.
- **What to do before each imported event** (the *Plan what to do before events* routine, hourly): new or moved events from a source are handed to the family's agent, which decides what the family must physically do before each (buy, pay, sign and return, send, book, collect; usually nothing, at most 3 steps) and reports it with `plan_done`. Typed-in and repeating events are never planned. Nothing new: no wake, no model call.
- **Planned as Calendar Desk plans.** The hourly planning follows Calendar Desk's rules: the family's existing TODOs are read first and one that already covers the work is tied to the event instead of a new step; each event gets a type and each step a kind from one table (Calendar Desk's, with a `deadline` type and three family kinds: sign and return, buy for the event, send to school), which the app checks; a kind the family dismissed twice as not important is not proposed again (at a place too: a cab to the same clinic); long-lead work (a passport renewal) is due weeks ahead but shows only when it is time to start; a moved event's steps move with it under the same keys, a timed one keeping its lead; at most 3 steps, and the planner never asks. A step Flock finds an existing TODO for is covered by it.
- **In "Your Schedule".** The app serves Flock's schedule widget (`schedule`, Calendar Desk's format, `plansEvents: true`): the family's events from the day asked for through the next 7, repeating ones on each day they fall on, cancelled ones left out, each tagged with who it is for. Flock shows them to everyone who may open the app; the PA's morning sort shows them but never proposes steps for them.
- **A brief for the morning and the evening** (`brief`): today's or tomorrow's events with their sources and to-dos, the to-dos to do, and what came in, moved or was cancelled since the last brief. Family Butler's 8 am and 9 pm briefs read it.
- **Events can repeat every year** (a birthday, an anniversary; a 29 February falls on the 28th in other years). An event shows who added it.
- **Events over several days.** A trip, a stay or a holiday has a last day (`end_date`; "Until (last day)" in the form): "Goa from 20 to 23 December" is on the Week page on each of its days (also in a week that starts after it began), on the Events page while it is still on ("Dec 20 to Dec 23"), in the brief and in "Your Schedule" on each day, nudged before its first day only, and planned as one event. It happens once: an end_date with a repeat, or on a deadline, is refused. `import_events` items take it too (a move by the event's own source keeps the trip's length). In the live run the Goa trip was kept as one day with the range in its notes: sent again with its `end_date` (and `notes: null`), it is changed, not doubled.
- **Monthly on a weekday.** A monthly event can come round on its weekday of the month instead of its date: "the first Sunday of every month" (`monthly_by: "weekday"`, from a first Sunday) or "the last Friday of every month" (`"last_weekday"`, from a last Friday). The event form has an "Every month, by" choice; the Events page says "Monthly on the 1st Sunday". A monthly event kept until now stays on its date, as before. In the live run the society committee meeting ("first Sunday of every month") was kept as the 6th of each month: sent again with `monthly_by: "weekday"`, it is changed, not doubled.
- **Nudges.** A timed event is nudged 30 minutes before unless it says otherwise; a deadline is spoken of a week before. There is no "evening before" reminder: the 9 pm brief covers tomorrow.
- **Times read the same on every day.** On the Week page, today's and tomorrow's times were in capitals ("5:00 PM TO 7:00 PM": the shared Schedule sets its big days' times that way) while the other days read "4:00 pm to 5:30 pm". They are in lower case on every day now.
- **Updating keeps everything.** On the first start after the update, each reminder becomes a deadline event on its due date (repeating as it did) with one to-do, due on its next day; a one-off already past comes across with no to-do, and the sample family's reminders are left behind. An event's reminder of exactly the old "evening before" value is cleared. The 2.x reminders stay in the app's database, untouched, as `v2_reminders_moved`. A 1.x install updated straight to 3.0 gets the same.

## 2.1.0

Needs Flock 0.19.0 or later.

- **Events can repeat.** An event has a Repeat (once, every day, every week, every month). One that happens every week is kept once and shown on the Week page in every week, and once on the Events page at the next day it falls on. An existing calendar keeps its events as they are.
- **A week in one go.** The agent adds a family's events in one step (`add_events`): each with who it is for, a date or the weekdays it happens on, its times, a note and a reminder. A person not in the family yet is added. A mistake refuses the whole step and says which event and which field. Until now it wrote one row at a time, and a child's classes ended up as reminders that the week did not show.
- **Reminders that are sent.** An event's reminder ("the evening before", or minutes before) and the reminders on the Reminders page are now handed to the agent when they come due, with the words to send. The app checks every 15 minutes.
- **A guide for the agent** (`guide`): what is an event and what is a reminder, and how to add them.

## 2.0.3

- The icon is the app's own illustration (`icon.svg`, the calendar drawn in its header), in place of the 1.x calendar tile.

## 2.0.2

- The move from 1.x holds up when an update does not go straight through:
  - an import left behind by an update that was rolled back is replaced with the 1.x rows as they are now, so a row added after that attempt comes across too;
  - when another import is already waiting, the 1.x tables are still set aside (kept), and their rows come across on the next start, once the other import is in;
  - when the kept names (`v1_members`, `v1_events`, `v1_reminders`) are already taken, the 1.x tables go to the next free names (`v1_members_2` and so on) and the app starts as usual instead of failing on every start.
- A 1.x reminder with any status other than pending (done, dismissed, cancelled…) whose time has not come is left out, as a done one already was; one whose time has passed comes across as before.
- Whether the 1.x rows have come across is now read from the kit's own record of applied imports, so a start interrupted at any point is finished by the next.

## 2.0.1

- An install updated from 1.x keeps its family's data. On the first start after the update, the 1.x members, events and reminders are carried into the new tables:
  - a member keeps its name and emoji, and its colour becomes the nearest theme tone;
  - an event keeps its title, date, start time, end time when it ends the same day, member (as `who`) and notes. An event that ran midnight to midnight becomes all-day. The category, a status other than confirmed, and the end of an event that runs past its day are written into its notes;
  - a reminder keeps its title and due time as a one-off, for its event's member. A reminder already marked done whose time has not come is left out.
- The 1.x tables stay in the app's database, untouched, as `v1_members`, `v1_events` and `v1_reminders`. Nothing is deleted. An install whose 1.x tables were empty starts with the sample family, like a new one.

## 2.0.0

- Rebuilt on the Flock component library as a kit app: a `week` page (this week's events as a Schedule, today and tomorrow big), an `events` page (every upcoming event, with add, edit and delete in place) and a `reminders` page (one-off, daily, weekly and monthly reminders, the one due soonest first), with the agent chat beside the page.
- New data model: `members` (name, colour, emoji), `events` (title, date, start and end time, who, location, notes, minutes before to remind) and `reminders` (title, when it is due, how it repeats, who), read and written through `/api/_data` like every kit app.
- Sample rows (a small family's week: the school run, football, the dentist, grandma's birthday) marked as samples the owner can clear.
- Needs Flock 0.15.0.

## 1.0.3

- The build installs the server's dependencies too (`bun install` at the app root, then the frontend). 1.0.2 only installed the frontend, so `bun run server/index.ts` failed on every start with `Cannot find package 'hono'`. The app now carries its own `package.json` and `bun.lock` for the server, as Meal Planner does.

## 1.0.2

- Builds with bun instead of npm.

## 1.0.1

- SVG icon served by the app and listed in the marketplace.

## 1.0.0

- First release.
