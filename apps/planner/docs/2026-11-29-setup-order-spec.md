# Meal Planner setup: question order, confirms, outline (2026-11-29)

> Changed (owner, 29 Nov): no outline is shown. Nothing said or saved is read back; "Anything special, like something
> someone doesn't eat, an allergy or a fasting day?" is asked once with the confirms (setupStatus.ts SPECIAL_ID), and the
> first plan follows their reply. The rest of this spec stands.

Owner-approved after the staging run on muse-glow-2882 (29 Nov, planner 4.3.0 = marketplace stage d70b18a). Evidence:
the Butler's full turns with every setup-focus and tool input/output are in
`/private/tmp/claude-502/-Users-shivashankar-Developer-flock/d995875a-5ce0-4fa4-b784-a88d3b35fcad/scratchpad/muse/turns.txt`
(read it before you start: it is what a real family said), the planner's rows after the run in
`.../scratchpad/muse/data/apps/planner/data/app.db` (sqlite, with -wal).

## The flow today (5.6.1-beta.6, owner 17 Dec: supersedes the rounds below)

1. **Meals**: one question, in code's words (setup.ts mealsAsk): "What do you usually eat for breakfast, lunch and dinner?
   Recall what you had in the last few days too. A voice note works best." The three meal ids stay apart; a skipped meal
   drops out of the words and is not planned.
2. **Anything special?** (a diet, an allergy, a special need), once, with the confirms.
3. As before, still before the plan: the planner's own follow-ups, the prep question (batter, sprouts) and a child's name.
4. **The first plan** (3 days), then on its OK the rest of the week.

Not asked before the plan: who cooks, the cook's meals and days, days off, who decides, who eats where, the children's food
and box, the grocery apps. What the family says about any of them in their own words is read and saved as before; a box is
their routine only when they mention it. No question is asked more than twice (setup.ts MAX_ASKS): after the second ask with
no answer read for it, it is closed (a meal question as answered, so the meal is still planned; any other as skipped). The
Butler never reads or imports past orders during setup: the Meal Planner reads them itself.

**After the first plan (owner, 17 Dec): "The 3-day plan is the setup-complete step. Nothing stays open after it."** Nothing is
asked as setup after it, and the Butler is never told setup is unfinished; a message that is not about the plan is ordinary
chat, and the daily messages run as for any home (they are gated only on the first plan being out). Kept: "OK" plans the rest
of the week and sends the Week page and the grocery question; a change sends the changed plan and the grocery question; no
reply plans the rest of the week anyway (rolling top-up) and 16 hours after the plan went (setup.ts SETUP_CLOSE_AFTER_HOURS)
hands out "Your week is planned: [Week
page](link)." with the grocery question, once. The grocery question is a question after setup: a named app or a yes opens the
grocery connect; "Not now" gets the short how-it-works message (with no app connected it names no cart and no ordering); no
answer gets nothing, ever (no nudge).

**Setup closed, for Flock**: the status's (and every tell answer's) `done: true`, kept from then on (`setup.doneAt`). It turns
true (a) in the person's own turn, in the answer to the tell that reads their answer to the grocery question (or the connect
offer, or to the plan when nothing is left to send), with how it works told once; or (b) at the latest at the first read from
16 hours after the first plan went (Flock's one reminder before the person's 24-hour window closes reads it), once nothing is
owed: after the tell that keeps the
hand-out as sent when one is owed, otherwise at once and silently. Before that `done` is false but the focus asks nothing; no
`act_now` except for the grocery question itself. After it an OK or a change is an ordinary plan change and a grocery answer an
ordinary ask.

## The flow (owner's words, decided 29 Nov; rounds 1 and 2 dropped in 5.6.1-beta.6)

1. **Cooking**: who cooks, which meals she makes, what time she comes, who cooks when she is off (and is anything eaten
   out or ordered in), who takes care of the cooking. With no cook: "Who cooks at home, and is any meal eaten out or
   ordered in, on which days?".
2. **Who eats where**: weekday lunch (who is home, who carries it, who eats out) + do the children eat the family's food
   and carry a box to school. Only these two.
3. **Breakfast and lunch**: one question: what they had this past week for breakfast and lunch, and what goes in each box.
4. **Dinner**: one question: this past week's dinners, with ordering in and special days.
5. **Confirms** from rounds 1–4: one message, at most two questions, only real uncertainty (see "Confirms"). No
   message at all when there are none.
6. **Outline**: the saved meal templates read back in template form, plus the special lines already saved, with
   "Anything special (something someone doesn't eat, an allergy, a fasting day)? Or is this right?". A reply that adds or
   corrects anything is saved, any allergy/fast/health confirm it raises is asked (one message), and the **updated
   outline** is shown again. On their yes: the first plan in that same turn.
7. **First plan** (first 3 days) → feedback → rest of the week (as today).
8. **Grocery apps**, after the first plan (5.6.1-beta.6, owner 17 Dec): the planner's own question, once, "Want me to help
   you order groceries for this plan? Even if not, connect your home's grocery accounts and I'll remind you when things need
   a refill. Which apps do you order on?", with the reply to their OK or to a change they ask for; or, with no reply to the plan 16 hours after it went,
   led by "Your week is planned: <week page link>." in place of asking about the plan again. Naming apps is the yes: each is
   signed in **in this person's own chat**; the first named is the main app (never asked). No reply: nothing more about
   groceries until they write. Never ask who orders the groceries. When the first read of a shop's orders has something to
   show, the next morning message asks once whether to remind them when things might be running out; refill reminders are off until a yes.

Removed: `differently` from the first round (it is the outline's "anything special", with `ownDish`); the groceries
half of `roles` ("who orders the groceries"); the rule "whoever orders connects in their own chat" (connectRules).

Outline example (the owner's house):

> Breakfast: one of idli, dosa, poha, pongal, upma. Sam's box: the same, with a fruit and soaked almonds.
> Lunch: rice, one gravy (sambar, rasam, kootu or kuzhambu) and one dry sabzi. Sam's box (school days): plain
> paratha rolled with the lunch sabzi.
> Dinner: rotis (dad: plain paratha) with a North Indian sabzi; Thu/Fri something new; Sunday ordered in (oats for dad and
> Sam).
> Anything special, like something someone doesn't eat, an allergy or a fasting day? Or is this right?

## Confirms

Kept, but only real uncertainty that changes the plan, each asked **once**:

| kind | example | source today |
|---|---|---|
| box | "Does Sam carry a box to school, and what goes in it?" | setup.ts:1140–1156 |
| who | "Who is Ekam? I don't have them among the people at home." | setup.ts:587 whoAsk |
| word | "What do you mean by 'X': one dish, or a different one each time?" — only for a word the catalog does not know | setup.ts:2274 kindsAsk |
| plate | "Is a roll the whole dinner, or do you have something with it?" — never when they said what goes with it | setupStatus plate |
| allergy | "Do you cook everything without peanuts, or only Ishaan's food?" | setup.ts:1653 |
| fast | "What does dad eat on the Thursday fast?" | setup.ts:1643 |
| health | "Dad, diabetic: which foods does that keep off the plate?" | update.ts:206 |
| visit/occasion, unplaced feedback, dishes/lunch fallbacks, held changes after setup | as today | update.ts |

Rules:
1. **Dropped entirely**: `unwrittenAsk` ("You said '…': which meal is that, and what's the dish?", setup.ts:1215).
2. **Asked once**: every confirm has a stable key; once asked it is never produced again; any reply after it closes it,
   including "I already told you". A later update never re-derives a closed one.
3. **During setup** confirms are not mixed into the rounds: they wait for step 5 (or, raised by the outline reply, for
   step 6's follow-up). At most two per message; allergy/health/diet ones always get their own yes.
4. After setup (normal use) confirms work as today (ask first, one at a time), still asked once.

### Contract between lane A and lane B

- Lane B owns where confirms are produced and stored: `server/update.ts`, `server/setup.ts`, `server/updateState.ts`.
  It stores open confirms in the setup state as
  `asks: { key: string; text: string; kind: AskKind; asked_at?: string; closed_at?: string }[]`
  with `AskKind = "box" | "who" | "word" | "plate" | "allergy" | "fast" | "health" | "visit" | "feedback" | "fallback" | "held"`,
  exports `type OpenAsk` and `AskKind` from `server/updateState.ts`, and closes an ask when a reply comes after it
  (`asked_at` set, a later family line exists). `planner_update`'s `confirm` during setup is `[]`
  (the status step carries them); after setup it is the open asks as today.
- Lane A owns how they are asked: `server/setupStatus.ts` reads `asks` (open = no `closed_at`), and its step machine
  gets `{ do: "confirm"; asks: OpenAsk[] }` (step 5, max 2, ranked allergy/health/fast first) and
  `{ do: "outline"; text: string; updated: boolean }` (step 6). Asking is recorded by the app when the focus hands
  the asks out, not by the Butler: lane A calls `markAsked(db, keys)`, a small helper lane B exports from
  `server/updateState.ts` that sets `asked_at`.
- If a lane needs the other's piece before the merge, stub it locally behind the exact names above; the merge
  reconciles.

## The fixes, by lane

Lane = one git worktree, one branch; only touch the files listed (anything else: say so in your report).

### Lane A — flow, confirm step, outline, grocery apps (`/Users/shivashankar/Developer/mp-so-a`)
Files: `flock.app.json` (setup list, `agentInterface` setup guide text), `server/setupStatus.ts`, `server/setupFocus.ts`,
`server/setupQuestions.ts` if needed, new `server/outline.ts`, their tests.
- A1 order and topics as in "The flow" (rounds 1–4 one topic each; `differently` + `ownDish` only as the outline's
  "anything special"; `roles` = who takes care of the cooking, inside round 1, no groceries half).
- A2 waitlist "Cook" ticked (household.help has cook) means there is a cook: the `cook` question is still asked (meals,
  days, time) unless the chat already said them. A saved "Your cook cooks every day" from household facts is not an answer.
- A3 confirm step (step 5) and outline step (step 6) as above. `outline.ts`: pure, from the saved slots/templates/rules
  (no model), short WhatsApp text, the family's own words where saved. The outline id is a setup question id
  (`outline`): their yes → `planner_set_answered { ids: ["outline"] }` → first plan in that turn; a correction →
  `planner_update` → the step shows the updated outline ("updated": the outline changed since last shown).
- A4 grocery apps after the first plan's feedback; `connectRules`: offer once, yes → connect now in this chat, read past
  orders; no shoppers clause anywhere; guide text in flock.app.json says the same.
- A5 guide text: "an update or feedback answer's `message` is sent first, word for word, then go on".
- A6 setup is not `done` while an ask handed out is still open or the outline is not answered.

### Lane B — reading answers, confirms (`/Users/shivashankar/Developer/mp-so-b`)
Files: `server/setup.ts`, `server/update.ts`, `server/updateState.ts`, `server/kinds.ts`/`mealRead.ts` only if a fix needs
it, their tests, `evals/households/` (new h19).
- B1 corrections replace: a reply that contradicts a saved meal template (same slot) replaces it; today it only adds
  (the six-curry lunch stayed after "we make only one of them plus one dry sabzi").
- B2 cook kept: a passing "the cook is off / when the cook doesn't come" never clears a saved cook (setup.ts:1449–1451).
- B3 people: waitlist placeholders (`spouse`, `kid`+age, `parents`/`father`…) are matched to the names said in chat
  (Lina = spouse, Sam = kid, dad = parents/father): one person, the placeholder renamed; a name the reads cannot
  place ("Ekam" from a garbled transcript) is a `who` ask, never saved as a person.
- B4 confirms: the contract above; `unwrittenAsk` gone; asked once; during setup `confirm: []`.
- B5 lists: "sambar, rasam, kootu, vatakuzhambu et cetera, and dal" at one meal = one of them on a plate (alternatives),
  not all of them.
- B6 dislikes: "when he doesn't like what we made (upma, cabbage sabzi) we make something else for him" = his own dish
  on those days, never "plan upma for him 2–3 times a week".
- B7 boxes: a box that is the family's meal as it is adds no box slot (h18's breakfast box rule); a box's extras
  ("one fruit and soaked almonds") are saved on the box.
- New eval household `evals/households/h19-muse-glow.ts` from turns.txt (the family's replies as the persona's facts),
  TRUTH written from what they said, not from what the app saved.

### Lane C — feedback and names (`/Users/shivashankar/Developer/mp-so-c`)
Files: `server/feedback.ts` and the feedback path of `server/update.ts` (`planner_feedback`, ~line 690–780 — coordinate:
lane B edits the setup path of the same file; keep your edits inside the feedback function and new helpers in
`server/feedback.ts`), `server/slotStore.ts`, `server/profiles.ts`, their tests.
- C1 feedback can merge two boxes into one ("you are repeating two lunch boxes… make one box for Sam"), remove a
  box, and rename a person ("Son's name is Sam") — the person renamed everywhere (slots' usual_people, rules' who,
  profiles), never a second person.
- C2 "update Monday to Wednesday too" plans those days again and returns the update `message`.

### Lane D — plan output (`/Users/shivashankar/Developer/mp-so-d`)
Files: `server/makePlan.ts`, `server/fillWeek.ts`, `server/messages.ts`, `server/recipients.ts`, `server/meals.ts` (only
the week text), their tests.
- D1 portion notes: a note counts an item ("Lina: two rotis", "Sam: three idlis", "dad: one burger"): any
  countable item, any meal; shown on a meal only when that item is on its plate; never on a meal without it (today
  "(Lina: two rotis…)" printed on Friday's paneer roll and Saturday's corn sandwich). Notes stay notes, not rules.
- D2 a person's swap carries into their box (Sunday: pancakes for Sam, so his breakfast box is pancakes, not upma).
- D3 an add-on meal keeps its own day's dish (dad's and Sam's Sunday oats), not the main meal's "ordering in".
- D4 `send_to`: only the real people at home, each once (no placeholder rows, no duplicates).

## How every lane works

1. **Tests first, from what a family would want** — write the failing test from the owner's words above and from
   turns.txt, before reading the prompt or the code path you will change; then make it pass. A prompt is read only to
   diagnose a failure.
2. Run only the test files you touch and their neighbours: `cd apps/planner && bun test server/<file>.test.ts`. Never
   the whole repo's suites in one go. `bun run check` is not needed per change.
3. Lanes B and D may run the offline evals (`apps/planner/evals/README.md`): lane B `bun evals/eval-setup.ts` (h1–h8 +
   h19, ~$0.02) before and after; lane D `bun evals/eval-plan.ts --baseline` freely and at most one judged
   `bun evals/eval-plan.ts` run. Report the before/after numbers. Keys come from the eval README's .env; never print them.
4. Git: always `git -C <your worktree>`; stage files by name (never `git commit -a` / `git add -A`); commit on your
   lane branch only; after each commit, check `git -C <worktree> log -1` shows it on your branch. Never push, never open
   a PR, never touch another worktree.
5. Plain language in user-facing text (WhatsApp): short, warm, no app words (slot, template, operation), no dashes as
   pauses.
6. Report: what changed per fix id, the tests added, test results, eval numbers (B, D), anything you could not do, and
   any file outside your list you had to touch.
