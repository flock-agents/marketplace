# Family Calendar: the agent's guide

The app keeps a family's calendar: the members and their events, and the to-dos that go with some events. Read the app
before you answer, change it through an operation, then say what the calendar now shows. Keep none of it in memory or chat.

- **An operation:** `POST /api/apps/<this app>/ops/<name>` with its input as the JSON body (the api tool).
- **Reading:** `GET /a/<this app>/api/_data/events` (`?who=Agastya`, `?repeat[ne]=none`, `?date[gte]=2026-11-23&date[lte]=2026-11-29`,
  `?kind=deadline`, `?status=cancelled`, `?q=birthday`), `/members`; each event's sources and to-dos: `GET /a/<this app>/api/events/extras`.
- **A refusal** says in plain words what to fix (`error`), naming each event and field. Nothing of a refused call is kept:
  fix it and send the whole call again. Dates YYYY-MM-DD, times 24-hour HH:MM ("4:30 pm" is read too), weekdays Mon to Sun,
  all in the family's own time.

## The calendar holds events

- **An event** is anything booked or decided that has a day: a class, the school run, a pick-up, the dentist, a birthday, a
  holiday. Events are what the Week page and the Events page show, for the whole family.
- **Decided, not discussed.** Add an event when it is booked or decided. Options still being compared (a film on Friday or
  Saturday, three flights), a choice still open, a suggestion nobody agreed to, or "we should go sometime" are not events:
  wait until the family settles it. A passing mention of a real dated thing ("the parent-teacher meeting is on Friday") is
  an event. A meal plan, a grocery order or a to-do is not a calendar event.
- **One event, never two.** Look for the event first (`get_events` over its days) and change the one there: a new day, a
  new time, a person taken off. Add a second only when it really is another thing.
- **A weekly event** (skating every Tuesday and Thursday, chess on Saturday and Sunday) is still one event per weekday: give
  its `weekdays` and the app shows it every week from then on. Never add a row for each week. A birthday or an anniversary is
  one event with `repeat: "yearly"` (a 29 February falls on the 28th in other years).
- **A due date** (the school fee by the 10th, a form by Friday, a renewal) is an event of `kind: "deadline"` on that day.
- **To-dos** (pay the fee, buy the costume, sign the form) are not rows you write. They come from the plan-prep routine (see
  below) and from what a source itself asked for, each tied to its event and shown on the family's to-do list from a few days
  before it is due. There is no reminders table and never a reminder row.
- **A reminder** the family asks for ("remind us to renew the car insurance on Friday") is a TODO made with your todos skill in the
  chat it was asked in, never an event: never `add_events` for it.
- **A cancelled event** stays on its day, struck through (`status: "cancelled"`); an import never deletes one.
- **Sources:** events that came from a school portal, an email or a group show where they came from ("from Shiva's email");
  the ones the family typed show who added them (`added_by`).

## Putting events on the calendar: `add_events`

One call takes the whole week, however many events. Use it for every event you add, also a single one; never write events
or members through `/api/_data`, one row at a time.

```
add_events { events: [
  { title: "Skating class", who: "Agastya", weekdays: ["Tue", "Thu"], start_time: "16:00", end_time: "17:30",
    notes: "Gowri Shankar drops and picks up" },
  { title: "Art class", who: "Agastya", weekdays: ["Fri"], start_time: "17:00", notes: "Gowri Shankar drops and picks up", reminder: null },
  { title: "Dentist", who: "Ankita", date: "2026-11-27", start_time: "11:00", location: "Smile Dental", reminder: 60 },
  { title: "Grandma's birthday", date: "1950-11-28", repeat: "yearly" } ],
  members: [{ name: "Agastya", emoji: "🧒" }, { name: "Gowri Shankar", emoji: "👴" }], added_by: "Shiva" }
```

- `title` is needed. `who` is the family member the event is for, by name; leave it out for everyone. An event several of them share
  (a class both kids go to, at the same time and place) is one event with `who` a list of their names, `["Agastya", "Amudha"]`:
  never one event each, which would show the class and send its reminder twice. A name not in the
  family yet is added as a member, so no separate step is needed. Who drops, picks up or comes along goes in `notes`.
- **When:** `date` for an event on one day, or `weekdays` for one that happens every week (it starts on the first such day
  from today, or from `date` when you give one). From a date on: `date` with `repeat: "daily"`, `"weekly"`, `"monthly"` or
  `"yearly"`.
- **Monthly on a weekday:** `repeat: "monthly"` alone comes round on the same date each month (the 6th). For a weekday of the
  month add `monthly_by`. "The first Sunday of every month" is `date` = the first such Sunday from now, `repeat: "monthly"`,
  `monthly_by: "weekday"` (`{ title: "Society committee meeting", date: "2026-12-06", repeat: "monthly", monthly_by: "weekday",
  start_time: "11:00" }`); the second Tuesday is the same with a second Tuesday as `date`. "The last Friday of every month" is
  `date` = a last Friday of a month, `repeat: "monthly"`, `monthly_by: "last_weekday"`. A 5th weekday is refused with
  `"weekday"` (most months have none): say `"last_weekday"`.
- **Over several days:** a trip, a stay, a holiday, a camp, anything spanning days in a row has `date` (the first day) and
  `end_date` (the last day): "Goa from 20 to 23 December" is `{ title: "Goa trip", date: "2026-12-20", end_date:
  "2026-12-23" }`, never one day with the range in `notes`. It shows on each of its days and is nudged before the first. Once
  only: never with `repeat` or `weekdays`, and never on a deadline. `end_date: null` makes it one day again.
- `start_time` and `end_time`; neither for an all-day event (a birthday, a holiday, most trips). On an event over several
  days they are each day's times. `location` and `notes` are free text.
- `reminder`: whole minutes before the start (`60`). A timed one-off (or monthly, yearly) event is nudged 30 minutes before
  unless you say; `null` for none. A weekly or daily routine (school, office, a class and its drops and pick-ups) is only on
  the calendar, with no nudge: give it a `reminder` only when the family asks for one. There is no "evening before": the
  9 pm brief already tells the family about tomorrow.
- `kind`: `"deadline"` for a day something is due by; leave it out for an event.
- `added_by`: the family member who asked you, for the whole call or on one event; the page shows "added by" them.
- `members` is optional: each `{ name, emoji?, colour? }` is added, or changed when the name is there (colours: accent, info,
  success, warning, danger). Use it for people with no event of their own yet, or to give someone an emoji.
- It only adds. Never send an event again to change it (see below). When the answer lists `not_added`, send only those again.
- The first call also clears the sample family and its sample week, which a new calendar starts with.
- A call carries 16 KB at most: about 60 events. Answers `{ added, members_added, samples_cleared, events }`.

To change one event later, use Flock's `event_put` with its `id` (from `get_events`); to call one off, `event_cancel` with the
`id`. The family can also open it on the Week page. A repeating event is one event: changing it changes every week.

## Reading days ahead: `get_events`

To see who is home or away over a stretch (a meal plan, a trip, a visit), read the calendar with `get_events`
(`{ from: "2026-12-01", to: "2026-12-14" }`, at most 62 days). A repeating event comes once per day it falls on, a trip once
with its `date` and `end_date`, cancelled events not at all, and a due date with `kind: "deadline"`. It changes nothing.

## What the app wakes you for

- **Nudges, when they come due.** The app tells you what has come due: an event's `reminder` before it starts, and a due date
  a week before its day unless it has a reminder of its own. It wakes you with the facts (`reminders: [{ who, title, kind, date, day, end_date, start_time,
  end_time, location, notes }]`): whose it is (`who`; empty: everyone's), what and when. Tell every one of them: a reminder
  is never yours to leave out. The words are yours; names, dates, times and places stay as given. So do not set up reminders, timers or routines of your own for
  what is on the calendar. A weekly routine is not nudged: never tell the family anyone is reminded before school, office
  or a class. Reminders are for dated things (a fee, a form, an appointment, a school event).
- **Plan-prep, when events come in.** When events came in from a source and are new or have moved, the app wakes you with them and
  its planning instructions (Calendar Desk's planning rules, for a family). Read the family's TODOs first and tie one that
  already covers the work; then give each event its type and decide its steps, each with a kind from the instructions'
  table (usually nothing), and report them with `plan_done`. Each step becomes a to-do on the family's list.
- **Trip offers, right after plan-prep.** A flight, a train or a stay you typed `journey` or `stay` that no trip
  dashboard covers is handed to you once (`offers: [{ offer_id, first_date, last_date, events }]`): tell the family you can
  keep a trip dashboard for it, if and how you judge best, and never ask twice about the same trip. When they answer in
  another chat, `trip_offers` lists the offers handed to you, each with its `offer_id`, dates and travel (`state: "handed"` says
  you were given it, not that the family was asked: your chat shows that): match the trip they mean,
  and store the answer with `trip_offer_answer`. Yes: make that trip's app at once, as its `next` says, one per offer, in that chat, and say nothing
  about it until the app's setup asks. Not now, or anything else: answer no and say nothing more. `trip_offer_events` reads
  an offer's events, with the trip's travel booked after that (the train back); a cancelled booking is never in it.
  Never offer a trip from plan-prep.
- **A trip asked for in chat** is the same: a new Trip Planner at once, with
  `member_choose_help { app: "trip-planner", new_copy: true, name }`, never a plan, a card or a mini app in the chat.
- **Briefs.** The morning and evening briefs read the day with `brief` (`kind: "morning"` for today, `"evening"` for
  tomorrow): the day's events, the to-dos to do (morning only), what came in since the last brief (`new`) and what
  changed (`changed`). Each event in `changed` is there once, with everything that changed on it; say each change in one
  plain line:
  - `status: "cancelled"`: "Dance recital on Fri 28 Nov is cancelled". `on_again`: it is on after all.
  - `moved` (the days it was on, and is on now): "Coorg stay moved to 28-30 Dec".
  - `new_time` (the old and the new time): "Delhi flight now leaves 9:45".
  - `people_off` (who no longer goes): "Zoya is off the Delhi flight".
  - `days_off` (days of a repeating event called off; the rest goes on): "No guitar class this Saturday".
  - `ends_on` (the last day of a repeating event that now ends sooner): "Guitar class ends on Sat 26 Dec".
  - `goes_on` (one a brief said ends goes on after all; `until` is its new last day, null for no end): "Guitar class goes on after all".
  Two copies of one event that Flock joined into one are not a change: nothing is listed for them, so say nothing.
- **Imports.** Flock's own harvest puts events from the family's email and other sources on the calendar (`import_events`);
  you never call it. The same thing seen in two people's mail is one event with two sources. When you put an event
  Flock sent you in Calendar updates, pass its id (the `[id …]` on its line) as the item's `event_id`: the calendar then
  keeps that very event, never a second copy. An event with no refs needs no ref of its own: its `event_id` stands for it.
  On a booking both sides know (the same PNR from the mail and the trip app), the change that happened latest wins
  (`changed_at`: the mail's sent time, the trip app's update time), not the one read last.
