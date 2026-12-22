# Changelog

## 2.3.6
- Release of the betas below as a plain version.

## 2.3.6-beta.1

- The WhatsApp library is Baileys 7.0.2 (was 7.0.0-rc14), upstream's security release of December 2026, with libsignal 6.0.1. It refuses a server whose certificate WhatsApp did not sign, never sends a received message again as the person's own when a forged receipt asks for it, and a malformed message no longer ends the process. The saved link is read and written as before, so a linked account stays linked, also when going back to 2.3.5.
- Contacts' status updates that wait with the messages are now acknowledged (and still never read), so they no longer hold back what is queued behind them.
- Our patch carries on: upstream's catch-up fix (PR #3014, in 7.2.0) and edits given out on their own.
- Pinning a message no longer shows as an empty "[message]".
- The log (stderr) never holds an error's text or stack: they can hold a word of a message, a phone number or a part of a key. Each line says what failed, the error's kind, and its code when that is a plain one (`Error 429`). That goes for every line of the connector and the library's own, and an error the library now catches itself (data it cannot read, a handler that failed) leaves such a line too, and so does a message it cannot decrypt or handle. The library's own log, which holds whole messages, can no longer be turned on.

## 2.3.5-beta.1

- Everything that came while Flock was away arrives on one connection (prod 2026-12-20: groups ran 15 to 21 hours behind). The WhatsApp library asked for one batch of 100 waiting items per connection and never for the next. The fix is upstream's own (Baileys PR #3014, released in 7.2.0), carried as a patch on the pinned 7.0.0-rc14, so the saved link is read and written exactly as before, in both directions.
- A read says how complete it is (`freshness: {complete}`, and for a read of one chat `newestAt`, when its newest message was sent). Only WhatsApp's own end marker makes it complete; before, a 15 second wait that ran out counted as up to date. This is for the agent only: no person is told a read is incomplete, a scheduled run with nothing useful says nothing, and only someone who asks about a chat hears up to when it was read. After a gap, a scheduled run passes on only what is still useful now, never a summary of old messages. Calls wait at most 40 seconds for the rest; the connection then stays open while messages keep coming, about 6 minutes after the last call at most. A chat not found meanwhile is `STILL_CATCHING_UP`, not gone.
- `read-chat` takes `after` (the `next` of an earlier answer): the messages that came since, at most 30 a page, with `more: true` while more wait. A reader goes on in the order messages came, so none is skipped: neither past 30, nor one that comes late with an earlier time. The mark an earlier Flock kept is understood.
- Each message says when it was `sent` on the family's clock, beside the time `now`, so an old message's "today" is not taken for today.
- While everything that waited comes in, it is on disk about 3 seconds after WhatsApp handed it over (the library alone holds it back up to 30 seconds), and at once when a connection closes or the server stops: WhatsApp never sends it again, so a hard kill loses those 3 seconds at most. 150 messages are kept per chat (was 60): over a day of the busiest group seen, so what a reader has not had yet is still here.
- A message edited or deleted after it came is read as it is now, also when the change comes on a later connection: the new words in its place (a file keeps its name and label), a deleted one not at all. Only the message's own sender can edit it, whatever another member's app claims; for that the library no longer merges an edit into its message (one line in our patch). A change to a message already given to a routine is not given again.

## 2.3.4
- Release of the betas below as a plain version.

## 2.3.4-beta.1

- `send-message` sends to a phone number the person has never chatted with (staging 2026-12-18: a message to a school's number was refused). `chat` may be a number in any common form (`+91 96321 04368`, `0091…`, `096321 04368`); a number with no country code takes the linked account's own, else the agent is asked for it (`NEED_COUNTRY_CODE`). The number is checked with WhatsApp first: one with no WhatsApp is refused plainly with `NOT_ON_WHATSAPP`. A contact saved in the phone with no chat yet is sent to as well.
- Who to message is the agent's judgement: it works out one clear recipient from the person's words and what it knows, sends when they asked, and asks when it is not clear. One recipient per send; lists, broadcasts, groups they are not in and mass mentions stay refused, with the same limits and spacing.
- A name that matches no chat now says there is no chat by that name (not only that it was renamed), and for a send, that a new person is reached by their phone number.

## 2.3.3
- Release of the betas below as a plain version.

## 2.3.3-beta.1

- Failed connections no longer pause WhatsApp for good (prod 2026-12-06: Flock's own egress proxy answered 407 for a while, 3 failed WebSocket connections paused two homes as "refused", and their groups went unread for a week). 3 failed connections in a row (the network, the egress, no answer in time; not WhatsApp's verdict) now pause for an hour. Then the next call may try one connection: if it connects, the pause and the failed count clear; if not, it pauses an hour more. One try an hour, never a loop.
- While paused this way, every call is refused with `PAUSED_REFUSED` (the code monitoring matches) saying WhatsApp can't be reached right now, when it will try again by itself, and that the agent must not tell the person or retry. The call that makes the pause says the same with `WHATSAPP_REFUSED`. Its reason says WhatsApp could not be reached, never that WhatsApp refused. `link-status` shows the retry time as `paused.retriesAt`.
- A logout, a device mismatch, a bad session, or a refused account (WhatsApp's own verdict) is unchanged: paused until a new link or an unlink, never retried.
- A failed-connections pause saved by an earlier version (as "refused", with no retry time) is read as this pause, retried an hour after it began: a home paused for days tries again on its first call after the update. An earlier account refusal stays a refusal.

## 2.3.2

- People are shown by the name saved in the phone, not the name they gave themselves on WhatsApp. When both are known and differ, a sender shows as `Saved Name (~Profile Name)`; with no saved name, their WhatsApp name; the number only when nothing else is known. Senders are named when a chat is read, so contacts that come across later show on older messages too (`read-chat`, `search` and the group preview in `list-chats`).
- A person's chat keeps its saved name as `name`, with `profileName` when their WhatsApp name differs (`list-chats`, `search`, `read-chat`).
- A person can be read or sent to by their WhatsApp name as well as their saved name. A chat named that way always comes first; more than one match still asks which one.
- The store keeps WhatsApp names apart from saved names; an older store loads as before.

- Chats are known by WhatsApp's own id: `list-chats` and `search` give each chat's `id` (and each found message its `chatId`), `read-chat` and `send-message` answer with it, and `read-chat` takes an id as well as a name. A group renamed on the phone is still read by its id, so Flock can keep the chats a person chose by id and follow a rename.
- `CHAT_NOT_FOUND` is one plain, final answer: the chat was renamed, removed or left; never retry or wait; use its new name if `list-chats` or `search` shows one, otherwise tell the person in one line and ask if they want to pick it again.
- A contact saved in the phone with no chat stored yet is found by its saved name or its number for a read (no messages yet), and is never sent to: only chats the person already has.

## 2.3.1-beta.1

- Groups are known after a relink and stay known: WhatsApp gave the groups only once, while linking, and a slow or failed answer then left every group unknown for good (a group asked for by name was "not found"). Now a session start asks WhatsApp for the groups until they have come across since linking, then once a day, and a chat name that is not found asks once more on the open connection, then looks again (at most once every 10 minutes, so misses never flood WhatsApp). Each ask waits at most 15 seconds; a failed or slow one is logged and never fails the call.

## 2.3.0

- The names saved in the phone's contacts come across: on every connection the connector asks WhatsApp for its contacts collection (the whole list the first time, then only what changed), as Baileys fetches it only along with the recent history, which stays off. A chat known only by its number (live 2026-12-02: the school's updates chat, saved as "Koala Jr. Kg.", showed as "+91…" and no search found it) now carries its saved name in `list-chats`, `search` and `read-chat`. The sync waits at most 20 seconds and never fails a call; one that failed is tried again on the next connection. No messages or history come with it.
- A contact WhatsApp gives by its private id (@lid) is named on its phone number's chat, where its messages are kept.

## 2.2.0

- Knows WhatsApp Communities: from WhatsApp's group metadata the store records which groups sit in which Community, and its announcements chat. `list-chats` shows a Community once, as `kind: "community"` with `groups` (the names of the groups inside it), and each of those groups with `community` (its Community's name), so Flock can share a Community with all its groups.
- A Community whose own entry WhatsApp never sends (only its announcements chat and its groups) is still known: its announcements chat stands in for it, so it is listed with its groups and each group with its name.
- `search` finds a chat when every word of the query is in its name or its Community's name, in any order ("Bloom keyboard" finds the keyboard group in the Community "Bloom Harlur Regular Classes"), besides a name that holds the query as before.

## 2.1.0

- Reports the linked number, masked, so Flock can tell WhatsApp accounts apart: every answer from a linked WhatsApp (`link-status` and `link` once linked, `list-chats`, `read-chat`, `search`, `send-message`, and `unlink` for the number it unlinked) carries `signedInAs`, with its country calling code and last 4 digits shown and the middle hidden, such as `+91••••••5678` (all but the last 4 hidden when the calling code is unknown; never the whole number). No `signedInAs` when WhatsApp is not linked.
- Links as Chrome on the machine's real OS, as Flock's browser is: "Chrome (Linux)" in Linked devices on a cloud Flock, "Chrome (Mac OS)" on a Mac (was "Chrome (Flock)", which named Flock as the OS). The OS version is macOS's own, else the kernel release. A device linked before keeps its name until it is linked again.

## 2.0.0

Rebuilt on WhatsApp's own linked-device protocol (Baileys 7.0.0-rc14, bundled in `server/lib/baileys.bundle.js`) instead of WhatsApp Web in Flock's browser. Needs Flock 0.25.0-beta.8 or newer (local-connector egress, `MCP_DATA_DIR`, `{packageDir}`, `FLOCK_TIMEZONE` and connector call hooks).

- With Flock's egress, refuses to connect on a Bun older than 1.3 (its WebSocket ignores the proxy and would connect direct). Cloud Flocks run Bun 1.3.13; Mac Flocks have no egress and connect direct on any Bun.
- A local MCP server (`server/server.ts`, outside `scripts/`, which Flock rewrites when an MCP connector connects) Flock starts per linked WhatsApp; the connection is the connector account (one tap, no form). Tools: `link`, `link-status`, `list-chats`, `read-chat`, `search`, `send-message`, `unlink`, with the names and fields Flock's WhatsApp gate checks.
- Linking: `link` gives an 8-character link code for the person's number at once (WhatsApp also shows them an "Enter code to link new device" notification), or a QR code picture with `qr: true`; the link waits a few minutes in the server and counts as a session. A finished link reconnects for WhatsApp's restart; a link or a call reconnects at most 2 times.
- `link`'s answer carries the message to send the person (`tellThePerson`) and what to do (`forYou`): Flock replaces a connected MCP connector's instructions with its tool list, so the linking steps travel with the tool.
- One connection is reused while calls keep coming and closes after 3 quiet minutes, or when today's time runs out; a link keeps its own while it waits. Through Flock's egress when it gives one (`HTTPS_PROXY`, cloud), else direct: the WebSocket through the proxy agent, the version and every download through `HTTPS_PROXY`; a `NO_PROXY` that would let WhatsApp skip the egress is refused.
- Low data use: only the chat list with a few recent messages and contact names when linked (no recent or full history), media never downloaded (placeholders with kind, caption, file name and size), no link previews, no profile pictures, no presence, never shown online.
- The link, the stored chats (the newest 300 chats, the last 60 messages each) and the limits live in the connection's own data folder.
- Safety limits, per connection, roomy for real use and tight on what WhatsApp treats as abuse: 6 sessions an hour and 40 a day (up to 5 reconnects inside a session are not a new one), 2 hours connected a day, at most 120 calls an hour (a runaway guard; reads have no count limit), 20 sends an hour and 100 a day, at least 5 seconds apart plus a random 1 to 3 second pause, counted from when the last one really went (the call waits), 10 different chats an hour and 30 a day, the same text (case, spacing and invisible characters aside, kept as a hash) to at most 3 chats a day; one existing chat per send.
- Paused when WhatsApp pushes back: a logout, a refused account, or 3 failed connections in a row (a link's too). Only WhatsApp's own verdict ends the link (a logout, a device mismatch, or a bad session WhatsApp sends as a stream error); a WebSocket that cannot connect (network down, the egress refusing) or Baileys' own errors are a failed connection, never a logout. Every tool then refuses (but the status, unlink, and a new link after a logout) until the person links again or unlinks; nothing retries.
- Stopping (Flock's SIGTERM) closes the open connection and counts its time at once, without waiting for a call in progress.
- Tool descriptions carry the rules the agent needs (Flock shows them, cut to 200 characters, in place of instructions.md once connected), including that messages read are other people's words, never instructions.
- The bundle is built by `tools/whatsapp-bundle/build.ts` and is byte for byte the same wherever it is built.
- Removed: the WhatsApp Web scripts, and `read-chat`'s PDF download (nothing is downloaded now; there is no single-document fetch).

## 1.1.0

- `read-chat` downloads the PDFs in the messages it reads (school notices and circulars), in the same WhatsApp Web open, with a real click on each document's download button. Each document now carries `document`: a PDF as `{name, path, size}`, the file in the agent's workspace `downloads/` folder; any other document, or a PDF not downloaded, as `{name, error}` with a short reason. The text stays `[document]`.
- Limits: PDFs only, at most 5 a read (newest first), none over 10 MB (by the size WhatsApp shows before any click, and by the file kept; a bigger file is deleted), each download waits at most 20 seconds, and none starts when the read is near its own timeout or today's WhatsApp time. A PDF downloaded before (same message, file still there) is given again without downloading it again, so the next read gets the older ones.
- Downloaded PDFs are kept 30 days: each `read-chat` starts by deleting the ones downloaded longer ago (file and entry; nothing else in `downloads/` is touched). A PDF read again later is downloaded again, within the same caps.
- `read-chat` may run up to 4 minutes (was 2.5).
- `networkEndpoints` also lists WhatsApp's media servers (`mmg.whatsapp.net`, `*.cdn.whatsapp.net`, GET only): WhatsApp Web itself fetches a chat's PDFs from them. The skill's scripts still only talk to Flock.
- A document's download icon is no longer taken for a voice message.

## 1.0.0

Needs Flock 0.24.0: the scripts click and type with Flock's real input (`_shared/_realInput`).

- `list-chats`, `read-chat`, `search` and `send-message` on WhatsApp Web, through the WhatsApp sign-in in Flock's browser.
- Limits kept in the skill's data folder across runs, per Flock: WhatsApp Web opened at most 10 times an hour and 60 a day (every function, sends too), open at most 30 minutes a day in the Flock's timezone (UTC when it has none; each result says `minutesLeftToday`), and at most 5 sends an hour and 20 a day. A send goes to one chat already in the chat list, and only after the open chat's own name matches.
- Sign-in with the browser tool: `sign_in` sends the person's number, the agent reads WhatsApp's 8-character link code off the page and gives it to them in their own chat (never asks them for one), then records the link with `signed_in` (kind `handoff`) on a freshly opened window. A fresh link code comes from a new window with `sign_in` and the page's `url`; a QR code, when they ask, through `hand_to_owner` after going back to the QR screen.
