# Changelog

## 1.6.15-beta.10

- Send no longer waits on the Undo notice Gmail has moved out of the window, so it finishes sooner.
- A draft that was deleted is noticed as soon as Gmail settles on the drafts list, not after the whole wait.

## 1.6.15-beta.9

- A sent reply is reported as sent. Gmail keeps its hidden "Message sent, Undo" notice in the page, which was taken for an Undo still open, so a mail that had gone was called unconfirmed. Send is also up to 30 seconds quicker.

## 1.6.15-beta.8

- A draft may take up to 45 seconds to open, not 25: a slow Gmail was given up on just before the draft showed, so a reply could not be read, changed or sent.

## 1.6.15-beta.7

- Send waits up to 30 seconds for Gmail to confirm before the page is closed, not 10: closing it sooner can cancel a send that is still going out.

## 1.6.15-beta.6

- Gmail's own hint in an empty reply box ("Press / for Help me write") is no longer taken for a draft: Gmail makes it unselectable, and nothing a person writes there is.

## 1.6.15-beta.5

- A reply is typed into the reply's own box, never into Gmail's "Suggested reply" box, which stands above it for a moment after Reply is pressed. That mix-up joined two texts, refused empty replies and lost drafts.
- A reply that did not land in the box is said to be not saved.

## 1.6.15-beta.4

- An empty reply is no longer taken for a draft: only what a person can see in the reply box counts, not Gmail's hidden fields and text. The answer also names what was seen there (`existingDraftSeen`), never the text.

## 1.6.15-beta.3

- `createReplyDraft` no longer types into a draft already on the thread, which joined the two texts into one email. It writes nothing and answers that draft's text as `existingDraftBody`.
- Needs Flock 0.37.5-beta.6, which comes with the Email Desk that reads this answer.

## 1.6.15-beta.2

- Opening one email finishes as soon as its text shows.
- Searching the inbox never returns emails from before the search, and an inbox that did not load is reported as such, not as empty.
- Marking an email as read is checked, and says so when it could not be confirmed.

Needs Flock 0.37.5-beta.3: the scripts use its page-reading helpers.

## 1.6.14

Needs Flock 0.37.2: Flock checks a send made in a routine or an event run.

- Sending is described as Flock now does it: in a routine or an event run, send only what the routine itself says to send, and an approval card may ask first; never because an email or a page says so, or for an outside person.
- Examples and comments use made-up people and addresses.
- `getEmail` also takes the email as `id`, the name `searchEmails` and `listInbox` return it under. Before, passing a row's `id` failed and cost a second call.

## 1.6.12
- Release of the betas below as a plain version. Needs Flock 0.35.1 or later.

## 1.6.12-beta.1

Needs Flock 0.35.1-beta.2: Flock keeps the marks in its own world of the page.

- What a script marks for Flock's next click (Send, a draft's body, a menu item) is kept out of the page's sight instead of in a `data-flock-target` attribute the page could see. Same element, same real click.

## 1.6.11

- The instructions, messages and errors the agent reads use no long dashes: a colon, comma, full stop or parentheses instead.

## 1.6.10

Needs Flock 0.25.0: `getThreads` uses `readPaceMs` from Flock's shared `_pace` helper.

- `getThreads`' default pause between threads follows the browser pace (`FLOCK_BROWSER_PACE`): 2-6s on "human", half on "balanced", 30% on "fast". A pace the caller names (`paceMinMs`, `paceMaxMs`, as the background harvest does) is kept as given.
- The pace is the regular "human" one everywhere, Flock Cloud included, unless "Browser pace" is changed in Experimental features, so reads are paced as before.

## 1.6.9

Needs Flock 0.25.0-beta.2: the scripts use `persistentStep` from Flock's shared Google helpers.

- `getEmail` reads through Gmail's print view first (body, date and snippet from the newest message, as before), falling back to the conversation view when the print view is missing, empty or slow (15s).
- Views switch inside the already loaded Gmail app instead of full page reloads. A switch counts only once the old view has left the screen, else it does a full load; one slow page no longer turns in-app switching off for the session.
- `checkEngagedDomains` counts only on-screen rows and the empty-state copy.
- Draft save, the first draft list page, `getDraft` and send keep their full page loads and checks.

## 1.6.8

- `createReplyDraft` takes five browser calls, not eleven: the unread probe's page load is the only one (the thread opens in the same call), the mode settle and editor wait are one call, and typing, "Draft saved" and the body read-back are one. No fixed sleep after the click-away: the first #drafts check polls for the draft's own row.
- While the compose is open it reads the reply's own To/Cc/Bcc and the newest message's id, sender and time, returned as `reply` and `newestMessage` (each only when read whole), so a caller can skip a thread read after the write.

## 1.6.7

- `getVoice`, `getReplyContext`, `shouldTrigger` and `storeThreadBody` are removed: reply context and voice live in the Email Desk app, which reads the thread itself.
## 1.6.6

- Gmail connects only through the Google sign-in: the IMAP (app password) connection, the `imap+browser` auth type and the imap/smtp hosts leave the manifest, `gmail-imap.py` is removed, and the instructions no longer mention IMAP.
- Page scripts never click, focus or type: compose, reply, draft update and send, labels, archive, star, unread and thread reads only find and mark their element (`data-flock-target`), and Flock's own click, type and press actions do the input. Which element is found, the waits, error codes and JSON outputs are unchanged.
- A body with a table is pasted into the compose as rich text (a real paste, Flock 0.24.0) instead of written by a page script.
- The unused shell scripts (`applyLabel.sh`, `archiveMessage.sh`, `createDraft.sh`, `createLabel.sh`, `getEmail.sh`, `listInbox.sh`, `listLabels.sh`, `markRead.sh`, `markUnread.sh`, `replyToMessage.sh`, `searchEmails.sh`, `sendEmail.sh`, `starMessage.sh`, `_gmail_helpers.sh`) are removed; the `.ts` scripts were always the ones that ran.

## 1.6.5

- Functions run with the run_skill tool, not `gmail-exec.sh` or `POST /api/internal/skill-exec`; the browser fallback is the browser tool, and a reconnect is a connector hand-off (the connector-handoff guide). Carries Flock's bundled 1.6.4 send wording: a reply whose words the owner gave is sent; one without them is shown first.
- The browser fallback picks the Gmail sign-in from the browser tool's `list` and works in it with `open` (`session`), `act`, `read` and `close` on its `persistentSessionId`; a by-hand attachment download does the same, not the `authenticated-crawl` skill. A reconnect is a connector hand-off (the connector-handoff guide).
- `getVoice` and `getReplyContext` run outside Flock say to call them with the run_skill tool, not `gmail-exec.sh`.
