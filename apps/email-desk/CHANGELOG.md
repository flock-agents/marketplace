# Changelog

## 3.4.3

- New mail is read a few threads at a time, so something you ask for from your Gmail no longer waits behind a long read. If Gmail stops part way, what was already read is kept.
- A reply is no longer added to the end of an older draft still sitting in Gmail. An old draft Email Desk wrote is replaced; one you wrote or changed is left alone, and your assistant asks you about it.
- Needs Flock 0.37.5.
- A reply you started but never sent is no longer taken for one you sent: your assistant tells you at once that it is there, it is not learned from as if you had sent it, and a fresh draft no longer closes its own card.
- Once a reply is saved your assistant tells you right away, without looking in Gmail again.
- When the draft was deleted in Gmail, Send still sends: the reply is written again and goes on the same press. If it would reach other people than the card shows, or someone has written since, it waits on a new card for you to look at. If you have answered since, nothing is written.
- When Gmail does not confirm a send, what Gmail showed is kept in the app's log.
- Send opens the draft in Gmail fewer times, after an edit and after an unconfirmed send, so it is quicker.

## 3.4.2

- Your assistant can name a mailbox by its address as well as its id when it reads a thread or writes a draft, so preparing a reply works the first time.
- A mailbox that is not one of yours, or an address two of your accounts share, is refused with the mailboxes that would work. Nothing is written and nothing is guessed.

## 3.4.1

- Removed an unused copy of Flock's old word rules for bookings and cancellations. Nothing the app does changes.

## 3.4.0

- A "Read new mail automatically" switch on your Email Desk page: Off stops Flock reading your new mail on its own, for every Gmail account; looking things up when you ask still works.
- Voice and "Delete my mail data" act only for the signed-in person whose Email Desk it is.
- Needs Flock 0.37.1.

## 3.4.0-beta.3

- Fixes the update to 3.4.0-beta.2, which failed to build on type errors in a test file. No change in behaviour.

## 3.4.0-beta.2

- Your voice, "Delete my mail data" and the reading switch act only for you, as Flock signed your page's request. A request that reaches the app another way (anything else on the computer) is refused, even if it names you.
- Needs a Flock that confirms who is viewing (`/api/apps/:appId/viewer-check`); on an older Flock the page says to update Flock.

## 3.4.0-beta.1

- The settings page has a switch, **Read new mail automatically**: "Reminders, updates and reply drafts from new mail. When off, I only read mail when you ask." Only you can change it. It is the same switch your Personal Assistant turns when you tell it "stop reading my email" or "start reading my email again"; turning it on here clears the pause.
- Needs a Flock with the email reading switch (`/api/apps/:appId/email-reading`); on an older Flock the page says to ask your Personal Assistant instead.

## 3.3.3
- Release of the betas below as a plain version.

## 3.3.3-beta.1

- A run that read your mail no longer posts a line about each mail, or that no drafts were made. A draft shows itself; mail that needs no reply is not news.
- A draft is never titled or addressed to you because you had already answered in Gmail. Whether a message is yours is decided in one place: sent mail, or any of your own connected accounts. Follow-ups, who a reply reaches and who wrote last all use it, so your other mailbox is never someone else.
- The card and its chat line name the people Gmail put on the reply, Cc included. The title names the first of them who is not you.
- A thread held in two of your mailboxes raises one follow-up, from the mailbox you last wrote from.
- A send rule sends a draft only when Gmail reports whom it goes to and they are exactly the people the rule is for. Anything else, or no report, and the draft waits for your Send.
- `reply_context` says who wrote last and when (`wroteLast`). When it was you, your assistant writes nothing, unless it is a follow-up or you asked.
- Your assistant now judges for itself whether a mail reads as sent by a system, whatever address it comes from.

## 3.3.2

- No long dashes in what the app writes: the drafting rules, the assistant's notes and a mail's preview ("subject · snippet"; older previews with a dash still read).

- Not customizable: every copy runs exactly this code, so updates always apply in full. Its title, labels, settings, routines and data stay yours.

## 3.3.1-beta.1

- The settings page shows your voice as soon as it is learned, without checking again every few seconds.
- A first read of your mail that did not finish is tried again on its own: after 15 minutes, then 1 hour, 4 hours, and every 6 hours after that. The search for older booking mail runs when it is due, without waiting for an hourly check.
- A follow-up reminder comes off Home as soon as the reply is read in, not up to an hour later.
- Removing a Gmail account also drops the retries waiting for it.
- Needs Flock 0.32.0-beta.1 or later.

## 3.3.0-beta.7

- Carries the files Flock installs a kit app from (`catalog.json`, `row-schema.json`, `settings.json`, generated by Flock's gen-schemas). Without them Flock found no starting point and every install of 3.3.0-beta.1 to beta.6 failed. It takes no starting rows or settings; nothing else changed.

## 3.3.0-beta.6

- Staging load test build: no changes.

## 3.3.0-beta.5

- Back to the 3.3.0-beta.3 content. The earlier step back to older content was a mistake and is undone; only the version moves on.

## 3.3.0-beta.4

- Back to the 3.2.1 content: the changes since then are undone, only the version moves on.

## 3.3.0-beta.3

- Staging load test build: no changes.

## 3.3.0-beta.2

- Staging load test build: no changes.

## 3.3.0-beta.1

- Built on Flock's app kit (`"assemble": true`): Flock builds each version once and every copy shares that build, in place of each copy compiling its own. The page moves to `src/pages/` on Flock's component library, which Flock copies in at build; the copy of the library the app carried (`src/flock/`) is gone. The page's title is the copy's own name. The build type-checks the page and the backend together (one `tsconfig.json`). The backend ships as one bundled file (`.flock-out/server/index.js`) and answers the kit's `GET /api/health`; Flock serves the page from `dist/`.
- Nothing else changes: the same page, routines, operations, store (`email-desk.db`), accounts and settings. Needs Flock 0.30.0-beta.2.

## 3.2.2-beta.1

- Staging load test build: no changes from 3.2.1.
