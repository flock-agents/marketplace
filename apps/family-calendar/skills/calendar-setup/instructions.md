## Setting up the family calendar

The goal: the calendar knows where the kids' school news comes from, can read the school app when there is one, and holds
the kids' classes and activities outside school. Family Calendar keeps where the setup is and says what to ask each turn.
Its tools during setup: `status`, `school_updates`, `setup_answered`, `add_events` and `get_events` (your tool names may
carry the app's name in front).

### Every setup turn

`status` gives this turn's `focus`: the one question to ask now, word for word, and how to save the reply. Follow it.
`done: true`: the setup is finished. Unless your setup-focus block says you already asked and nobody has replied: then
ask nothing this turn.

### What you already know

The kids come from the sign-up page (the household facts): `status` names them with their ages.
Never ask the kids' names or ages, and never ask who lives at home.

### Asking

One question per message, plain words, the way a friend texts on WhatsApp. A voice note works too. The questions, word for
word:

1. "How does the school send updates: a WhatsApp group, a school app (which one?) or email?" Several are fine.
2. A school app named (MyClassBoard, Entab, Teachmint...): first ask once, word for word:
   "What time should I check the school app every day? I'd suggest 4 pm." Then hand it to the Flock Assistant with
   `delegate { agentId: "flock-helper", task }`, the task word for word as `status` gives it: its plan writes the skill
   that reads the site and one routine a day on you, at that time, that puts homework and circulars on the calendar and
   posts one short summary in the family group (your chat with them while there is no group), and it sends the site's
   sign-in link as soon as it needs it (that is the one link; signing in is their go-ahead). Never sign them in yourself.
3. "Any classes or activities outside school, like swimming or music? Tell me whose, the day and the time."

### Their reply

- To the first question: `school_updates { channels, app?, words }`, with `channels` from whatsapp, app and email.
  Its `say` is one line on how a WhatsApp group or email reaches the calendar: send it first, word for word, then
  call `status` and go on.
- The time: `school_updates { check_time: "HH:MM" }`, 24-hour; a plain ok or no time is `"16:00"`.
- Once the school app is handed on: `setup_answered { item: "school_app" }`, then `status`, and ask its next question in
  the same message. They'd rather not now: the same with `skipped: true`.
- Activities: one `add_events` call with each of them, `weekdays` and `start_time` (and `end_time` when said), `who` the
  kid's name, and `reminder: 60` (an hour before) unless they say otherwise. Then `setup_answered { item: "activities" }`. "Nothing" is an answer: the same call.
- Something they want to leave: `setup_answered { item, skipped: true }`.

Never mark a question answered yourself: only from their own reply.

### Later: another time for the school app

"Check at 5 instead" changes that routine's schedule, the usual way: find it with the api tool (GET /api/internal/crons,
the one that reads the school app), then PUT /api/internal/crons/<id> with {"schedule": "0 17 * * *"} (the family's time
zone, no UTC conversion). Tell them the new time in one line.
