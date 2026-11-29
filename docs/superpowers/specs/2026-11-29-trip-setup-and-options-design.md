# Trip setup and options: Butler talks, the app keeps the trip and makes cards (design rev 3, not built)

Owner, 2026-11-29 (after stopping the sim runs): "App gets options in JSON from LLM call or search API call. And it can be
cities, places, flights, trains, whatever. We use it to build cards." "How do we make use of memory for preferences. Like
who are family members, what was the last trip like, etc. Isn't that why sending the message to the agent makes sense?"

This revises `2026-11-29-trip-yes-to-app-interview-design.md` (rev 2). Everything in rev 2 that is not named below stays.

## 1. The split

| | Butler (the agent) | Trip Planner (the app) |
|---|---|---|
| Talks to people | Yes: any chat (Family group, its own chat, WhatsApp), any time, in its own words | Never. It reads no person's message |
| Knows | Memory: who the family is, ages, the last trip, what they liked or disliked; household facts | The trip: route, days, bookings, dates, what's known/confirmed, the options it holds |
| Decides | What to ask the family, what to ask the app for, and with which likes | What a trip needs next (`status`), the dates of every row, how options become cards |
| Fetches options | No. It asks the app | Yes: as JSON, from a model call or a search, then cards |

**Why:** preferences live in Butler's memory and household facts; the app cannot see them. So every message goes to Butler
(the only one who can use memory), and Butler passes what matters to the app on each request.

## 2. The setup (stage's structure, unchanged in Flock)

Stage's setup as Yogesh built it: the manifest declares `setup.status` + `setup.skill` + `offer`; every Butler turn in the
setup's chat gets the app's `focus` text in a `<setup-focus>` block; Butler talks and calls the app's ops; after each turn the
keeper reads `status` again (`done` closes it, `act_now` gives one more turn).

The trip's setup is only this:

1. On Yes, Butler makes the new copy (rev 2 §7, Flock F1/F2 as built) and saves what the calendar offer and its memory say:
   `set_trip_name`, `set_route`, `set_brief` with `known` naming the fields from the offer or memory, one `add_booking` per
   booking. Names and ages from household facts are saved as confirmed; from memory only, as known.
2. `status` reads the trip and answers the focus: what to ask back (known), what's still missing (needed, never answered),
   "one short message". The §3 question list and the needed rules from rev 2 stay.
3. Butler asks in its own words, adds what memory suggests ("last time the drive was too long for Agastya: train this
   time?"), and saves replies through the app's ops: a yes → `setup_confirm`, a correction → `set_brief` without `known`.
4. When every needed item is confirmed or skipped, `status` returns `act_now` once: "Ask the app for this trip's options
   (§3), passing what the family likes from memory." Butler makes one `ask_options` call per kind the trip needs.
5. The next `status` is `done`.

**Not rigid:** the app never scripts the conversation. Answers may come in any order, several in one message, from any
family member, before they are asked, or days later. Outside a setup there is no focus block at all: "move it a day later"
three days on is Butler calling `set_brief` / `change_route`, as for any app. The setup is just the app's list of what's
still missing.

## 3. Options: one request, JSON, cards

New op **`ask_options { kind, for?, ask?, likes? }`**:
- `kind`: `cities` · `places` (places to visit / things to do) · `flights` · `trains` · `stays` (any other kind the card
  set can show is added the same way).
- `for`: a route row id (a leg or a stay) for live kinds; omitted for the whole trip.
- `ask`: what the family asked for, in their words ("not a long drive", "near the beach").
- `likes`: what Butler knows from memory that bears on it ("Agastya is 6; prefers overnight trains; liked the Coorg
  homestay, not big resorts").

The app answers at once `{ ok, said }` and fills cards when the options come:

| Kind | Source | How |
|---|---|---|
| `cities`, `places` | the app's model call (`POST /apps/:appId/model`, structured JSON out) | one call with the trip, `ask` and `likes` → JSON list (name, one line why, best time, area) → cards; photos by the app's own lookup (photo-find, as today) |
| `flights`, `trains`, `stays` | a search | the app starts its own Find job for the row, the same path as the Find button, with the dates, travellers, nights and currency computed in code; the job's agent searches and returns JSON via `add_candidates` → cards; `ask`/`likes` go into the job payload so the job's ranking uses them |

Without `for` on a live kind, the app starts the Find job for every unbooked row of that kind. Booked rows are never
searched.

Cards are built the same way for every kind (rev 1 card shapes: route rows for legs/stays, activity cards for places,
city cards for cities). The model call never invents a price: prices only come from a search.

## 4. Likes go back to memory

What the family picks or turns down on a card is what Butler should remember next time ("picked the overnight train",
"turned down the resort"). The app records each pick/turn-down with the card's kind and one line about it, and
`changes_since` returns them. Butler reads `changes_since` on its next trip turn and saves the likes to its memory.

## 5. What this removes from the build so far

- `apply_setup` (the app's model call reading the setup transcript) and its `setup` model task. Butler does that reading,
  with its memory.
- Butler looping over `row_dates` to send `add_candidates` itself (Task 4b part 2, and the `act_now` FILL_NOW text).
  `row_dates` stays as a read; `add_candidates` from a Find job is unchanged. `add_candidates` with a row's own dates and no
  Find job is removed.
- The trip-setup skill's text about `apply_setup` and filling rows.

What stays from tonight's build: a new copy per trip, setup in the Family group, another member's answers saved, failed
installs cleaned up, the Butler upgrade replacing changed sections, trip dates following the travel, known vs confirmed,
"2 adults, 1 child (6)", no Flock Assistant path, and the sim-round fixes.

## 6. Tests (before any live run)

- **App, offline:** `ask_options` per kind with a fake model / fake job → cards; live kinds start one Find job per unbooked
  row with code-computed dates; booked rows are skipped; picks and turn-downs show in `changes_since`.
- **Butler, offline:** a small set of chat lines → the expected app calls, including memory use (likes passed in
  `ask_options`) and answers in odd orders, from another member, or days later.
- **Sims:** the five rev 2 scenarios, re-run once the above pass.

## 7. Open (owner's call)

1. **The search source for live kinds:** the app's Find job (an agent with Flock's search tool and the browser, as today),
   or a direct search API call from the app's code where Flock has one. This design uses the Find job; a direct call is a
   later swap behind the same `ask_options`.
2. **`places` from the model call or a search:** a model call is cheap and quick but can be out of date (opening hours,
   closures). This design uses the model call for the list and keeps the existing "suggest things to do" job for when the
   family asks for current details.
