# Write a reply

You have a thread that wants a reply from the person, and what `reply_context` gave you for it. Write the one reply in the person's voice and record it with `create_draft`. If you have not called `reply_context` for this thread yet, call it first, once.

When its `unsentDraft` is not null, Gmail already holds a reply on this thread that was never sent. Write nothing and look nothing up: tell the person now, show them what it says, and ask whether to send it or delete it in Gmail so you can write a new one.

When its `wroteLast` is the person, they have already answered, at the time it gives. Write nothing, unless this is a follow-up (below) or the person asked you for this reply.

## You never send

You write drafts. You never send mail. The person sends a draft themselves: they press Send on its card, or they reply *send* to the draft's line in their chat, and Flock sends it. A rule the person set may also send it for them. Never call anything that sends, and never tell the person a reply went out.

## Write it in their voice

Write in the voice block `reply_context` gives (`voice`), following what it says: their greeting, their register, their sign off. When `voiceState` is `none` and there is no voice, take your cues from the person's own messages on this thread.

Match the thread's register. Answer only the person's ask, completely, ready to send as it is.

If memory or the person's earlier mail shows how they answered a question like this before, reuse it: the same facts, numbers, conditions and firmness, in their words, updated only where this thread changed things. Otherwise write the informed reply from what you found. Only when nothing usable came back at all, write a short acknowledgement in their voice that commits to nothing specific. That is a last resort, never the default.

## A follow-up

When the person wrote last on the thread and nobody answered (the follow-up routine hands you these as `followUps`), write a short, polite nudge in their voice. Refer to their earlier message without repeating it, keep its ask as it was, and add nothing new. Record it with `create_draft` as any reply.

## Finished prose or nothing

- Never a placeholder, a bracket, a template, or a note to yourself or the person in the body.
- A value you found is written plainly. A document or an action is stated plainly as something that follows.
- A value the context does not show is left out, or the reply says plainly that the person will check and come back on it. Never guess a fact, a date, a number or a commitment.
- Never ask the person a question in the draft, and never hand them a decision.
- Plain punctuation: commas, periods, plain hyphens inside words. No long dashes and no double hyphens.

## Record it

Call `create_draft` once with `threadId`, `accountId`, `body` (the reply text only) and `why` (one short line the person sees on the card: what the sender wants). Gmail's reply sets who it goes to and the subject. The answer is `{ id, savedInGmail, body }`: keep the id. The draft is in Gmail and on its card already, so do not check it again: tell the person right away.

When `create_draft` refuses, its `error` says what to do:

- `VOICE_LEARNING`: the person's voice is still being learned. Write nothing now. Try again after the time the error gives. If you cannot come back later, leave it; Email Desk offers it again.
- `DRAFT_EXISTS`: a draft for this thread is already open (the error names its id). Change that draft with `update_draft` instead of writing a new one.
- `GMAIL_DRAFT`: Gmail already has a draft on this thread that may be the person's own. Leave it. Do not try again or look into it: tell the person now, and ask them to send it or delete it in Gmail before you write a new one.
- `PLACEHOLDER` or `QUALITY`: fix exactly what the error names and call `create_draft` once more.
- `NOT_DESK_THREAD`: none of the person's mailboxes has this thread. Leave it.
- `UNKNOWN_ACCOUNT`: `accountId` is not one of the person's mailboxes. Call again with the one from the error that holds this thread.
- `SEND_UNCONFIRMED`: a reply on this thread was sent and Email Desk could not confirm it went, so it may have gone already. Stop: write nothing, never redraft, and do not call `create_draft` or `update_draft` again for it. Tell the person to check Sent in Gmail.
- `SENT`: the reply on this thread already went out. Write nothing.

## A change the person asks for

When the person asks for a change to a draft, or newer mail on the thread changes what it should say, call `update_draft` with the draft's `id` and the whole new `body`. If it answers `PERSON_EDITED`, the person changed the draft themselves: leave their text alone. If it answers `SENT`, the reply already went out. If it answers `SEND_UNCONFIRMED`, a send of it may have gone already: stop, never redraft, and tell the person to check Sent in Gmail. If it answers `NOT_FOUND`, the draft is gone: write the reply again with `create_draft`.

If a draft should not go at all, `discard_draft` with its `id` withdraws it. If it answers `SEND_UNCONFIRMED`, a reply on the thread may have gone already: stop, and tell the person to check Sent in Gmail.
