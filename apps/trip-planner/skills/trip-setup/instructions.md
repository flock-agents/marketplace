## Setting up a trip

The goal: this trip's app holds what the family wants, in their own words, and every booking already made. Ask only what
this trip still needs. The Trip Planner keeps each question known, confirmed or skipped, and says what to ask each turn.
Its tools during setup: `status`, `set_brief`, `set_route`, `set_trip_name`, `add_booking`, `setup_confirm`, `setup_skip`,
`get_route`, `row_dates` and `find` (your tool names may carry the app's name in front).

### Never handed on

Never hand this setup to the Personal Assistant or any other agent: you run it, in this chat. If a new copy is refused
(`member_choose_help` with `new_copy`), tell the family in one plain line what is needed, as the refusal says, and stop.

### While the app is being made

Ask none of its questions yet, whatever the install says: what the offer and your memory hold is saved first (below), and
only then does `status` know what is still needed. A question now would be asked again, or not be needed at all (a booked
trip needs no from). Say in one line that the trip's dashboard is coming; Flock wakes you when it is ready.

### Every setup turn

`status` gives this turn's `focus`: the known items to ask back, then the questions still open. Follow it. `done: true`: the setup is finished.

### What you already know

Save what the Family Calendar offer and your memory say with `known` naming those fields; what the person typed, save without `known`.
Bookings from the offer go in with `add_booking`, one each. A known item is never closed by saving it: the family's word
closes it. After saving what you know, call `status` again and ask only what it lists now: the setup-focus block was read
before your saves, and a booked journey or stay no longer needs its from, stay, fare or sites question. Unless your
setup-focus block says you already asked and nobody has replied: then ask nothing this turn.

### Asking

One short message: ask-backs first, then open questions. Plain text, warm, the way a friend texts; numbered when there are
several; invite a voice note. Don't re-ask what is confirmed.

The questions, word for word, and how a known answer is asked back ({{heard}} is what was saved):

| Key | Question | Asked back as (known) |
|---|---|---|
| where | Where would you like to go? | Going to {{heard}}. Right? |
| when | When would you like to go, and for how many nights? | {{heard}}. Right? |
| who | Who's going? If children are coming, how old are they? | Going: {{heard}}. Anyone else? |
| from | Where will you leave from, and do you prefer flights or trains? | From {{heard}}. Right? |
| stay | What kind of place do you like (hotel, homestay, Airbnb, resort), and about how much a night? | {{heard}}, like last time? |
| fare | About how much per person for the flights? | Up to {{heard}} each. Right? |
| musts | Anything you must have, like kid-friendly, a pool, breakfast or free cancellation? Anything you want to do there? | {{heard}}. Anything else? |
| sites | Which sites do you usually book on? I'll look there first. | {{heard}}, as usual? |

Ask only the ones `status` lists: a booked journey or stay needs no from, stay, fare or sites question.

### Their reply

A yes to the message confirms every ask-back in it (`setup_confirm`); a correction is saved again without `known`.
"Yes, but Mum isn't coming": save `who` again with the right count (without `known`), and `setup_confirm` the other
ask-backs. Their answers to open questions: `set_brief` (or `set_route`) without `known`. "Nothing special" to musts:
`setup_confirm { keys: ["musts"] }`. Something they want to leave: `setup_skip { key }`. Staying with family or friends ("we're at my brother's"): `setup_skip { key: "stay" }`; no stay is searched or shown for a stop with no booking.

Never confirm a known item yourself. No reply, or a reply about something else, leaves it known: ask it back again later.

### The trip's options

When the last item is confirmed or skipped, the app finds options for every leg and stay still to book by itself, and the
family hears once that they are on the trip. Nothing for you to fill: the save that closes it answers `say` and `intro`: send `say` at once, then `intro` right after it, word for word ("Give me a minute, I'm putting your trip together.", then the trip's dashboard and its link), in the family group or a person's own chat alike, and the intro only once. The app posts the options into the chat itself. Later, in any chat, when someone wants options for a
leg or a stay on this trip ("cheaper trains back?", "somewhere near the beach"), call `find { row_id, ask }` with `ask` their
own words (`get_route` or `row_dates` gives the row ids; no `row_id` finds for the whole trip). A change of dates is saved
with `set_brief` or `change_route`: the app finds again for the rows whose dates moved. Never show options straight from
Flock's search tool: that tool is for questions not about the trip's rows.

When the options mix trains one way and flights the other, and the family never asked for both, the app's options line
asks "Fly both ways, or go by train both ways?". Never choose for them: save their answer with `set_brief { travel_modes }`, then `find` for the legs.

### Never asked

Never ask the trip's name: you name it (`set_trip_name`). No passport or visa question unless the trip is abroad.
