// createReplyDraft.ts — a threaded draft that returns its id (task-10 brief).
//
// Incident (2026-09-08): createDraft (a new compose) and replyToMessage (an
// in-thread reply) both return no id. A live run called createDraft, then
// replyToMessage, was killed by a timeout mid-write, then retried with
// createDraft again — three write calls, two drafts, no way to tell which
// draft was which. This script composes the reply IN the thread (so it
// threads correctly) and then polls Gmail's #drafts list for the row it just
// created, returning that row's id so the caller can address the exact draft
// it made.
//
// Reply-all is the CALLER's responsibility, not this script's: `to` and `cc`
// are taken verbatim (Ghostwriter §2b computes the full reply-all set from
// getThread's per-message to/cc) and are never trimmed, deduped, or "tidied"
// here — dropping a recipient silently removes someone from a thread they
// were on. Signature widened 2026-09-08 to match the drafting app's draft_email.
//
// This function must never send. It composes and saves a draft only — no
// path in this file calls or falls through to sendDraft/sendEmail.

import { draftRowForThread, type DraftListRow } from "./_draftRows";
import { gmailViewUrl, pollInPageScript, parsePollResult, searchViewReadyExpr } from "./_gmailNav";
import { extractDraftBody } from "./_draftBody";
import { hasTable, pasteComposeBodyActions } from "./_bodyHtml";
import { findReplyAll, findReplyAllMenuItem } from "./_replyAll";
import { waitForDraftSavedScript } from "./_composeSave";
import {
  openThreadActions,
  parseOpenThread,
  settleReplyActions,
  parseSettleReply,
  writeBodyActions,
  parseWriteBody,
  enterEmptyReplyBoxActions,
  readHeldDraftAction,
  stoppedAtHeldDraft,
  parseHeldDraft,
  replyFactsFrom,
  confirmDraftRowActions,
  type ReplyFacts,
} from "./_replyDraftSteps";
import {
  errorJson,
  checkBrowserFetchError,
  requireBrowserSession,
  validateId,
  urlencode,
  persistentCreate,
  persistentInteract,
  persistentInteractRaw,
  persistentClose,
} from "../../_shared/_google_helpers";
import { invalidateCachedThread, rememberDraftThread } from "./_threadCache";
import { unreadProbeQuery, unreadIdsExpr, wasUnread, probeSummary, MARK_UNREAD_ACTIONS, parseMarkResult, type MarkResult, type UnreadDiag } from "./_unreadState";

// Fix round 1 (Critical + Important #3): the probe and restore ride on TOP of the 90s
// SLOW_SKILL_TIMEOUT_MS ceiling (server/src/skill-executor.ts) — a draft write that is already
// saved and confirmed must never be lost to a slow restore hop. RESTORE_WAIT_MS is a tight
// ceiling (not a delay: it resolves the instant the selector is met), and
// RESTORE_BUDGET_MS skips the restore outright once too much of the 90s is already spent.
// Final review I1: the probe must never be able to FAIL the operation it rides on. It used to open
// with a `waitForSelector ".AO"` action -- a timeout there makes persistentCreate call errorJson and
// the process exits, so a slow Gmail load killed a draft/read that used to succeed. The session is now
// established by the navigation alone, and the readiness wait lives INSIDE the probe poll, which
// returns ready:false instead of throwing; an unsettled probe counts as "not unread" (fail-closed).
// 20s is the skill's usual cold-load ceiling.
//
// Async confirmation (2026-09-24 round 3): MARK_UNREAD_ACTIONS' confirmation step now polls up to 5000ms for a
// confirmation signal plus a fixed 1500ms flush wait (~6.5s worst case) before it returns. Started
// at the RESTORE_BUDGET_MS ceiling (60s), that puts the restore call's own return at ~66.5s —
// still well inside the 90s SLOW_SKILL_TIMEOUT_MS. The evaluate action's own per-call timeout
// (server/src/browser-sessions.ts, options.timeout || 30000) already covers the ~6.5s with room to
// spare, since this call passes no `delay` override — no timeout change needed on either budget.
const PROBE_POLL_MS = 20_000;
const RESTORE_WAIT_MS = 10_000;
const RESTORE_BUDGET_MS = 60_000;

// --- Pure extraction (unit-tested, no browser) ---

// The row matcher and the #drafts scrape live in _draftRows.ts so
// findDraftForThread.ts (the C3 recovery lookup) matches rows by exactly the
// same rule as the write it recovers. Re-exported here because this module was
// their original home and gmail-draft-id.test.ts imports them from it.
export { draftIdFromRows, type DraftListRow } from "./_draftRows";

// --- Script entrypoint (browser-driven compose) ---
if (process.env.SKILL_PARAMS !== undefined) {
  runScript();
}



// Confirm the draft IN THE SESSION THAT WROTE IT, before that session is torn
// down. This used to open a SECOND persistent session against #drafts after
// closing the first, which was wrong twice over:
//
//   1. It destroyed the compose's browser context the moment the blur fired.
//      An inline reply that UPDATES an existing draft survives that; a
//      brand-new one does not -- verified live, a first draft on a clean thread
//      reported "Draft saved" and was then absent from #drafts, while the
//      identical compose left open persisted every time.
//   2. It then raced its own write across two contexts for no benefit.
//
// Switching this page to #drafts is also exactly what a person does to commit
// an inline reply -- click away from the compose -- so the commit and the
// confirmation are one action, and the draft is proven to exist before
// anything is destroyed.
//
// Bounded (3 attempts, 2s apart) so a missing row can never hang the 90s
// slow-function timeout, and "no row" stays a legitimate, reportable answer.
//
// 2026-11-24 (speed): the FIRST attempt also carries the click-away
// (SAVE_AND_CLOSE_ACTIONS) in the same call, with no fixed sleep after it (that
// click as its own round trip plus a 2s wait cost 10s live). Each attempt polls
// until the thread's OWN row is in the list, not merely until the list settles,
// so it waits exactly as long as Gmail's save takes; the row is then matched by
// the same rule as before. Bounded at 15s, then 2 x 5s.
const CONFIRM_WAITS_MS = [15_000, 5_000, 5_000];
async function confirmDraftRow(persistentId: string, threadId: string): Promise<DraftListRow | null> {
  for (let i = 0; i < CONFIRM_WAITS_MS.length; i++) {
    try {
      // Raw: a failed step means "not visible yet", never an exit out of the
      // writer (persistentInteract exits on an HTTP error, so a catch around it
      // was dead code): the draft may well exist, and the caller must be able to say so.
      const step = await persistentInteractRaw(persistentId, confirmDraftRowActions(threadId, CONFIRM_WAITS_MS[i], i === 0));
      if (step.httpCode >= 400) continue;
      const { result: rows } = parsePollResult<DraftListRow[]>(step.body?.content);
      const found = draftRowForThread(Array.isArray(rows) ? rows : [], threadId);
      if (found) return found;
    } catch {
      // As above: not visible yet.
    }
  }
  return null;
}

function runScript(): void {
  // Fix round 1 (Important #3): clocked from the very top of the script, so the restore-budget
  // check below measures against the SAME ceiling skill-executor.ts is about to enforce.
  const startedAt = Date.now();
  const params = JSON.parse(process.env.SKILL_PARAMS || "{}");
  const threadId: string = params.threadId || "";
  const to: string = params.to || "";
  const cc: string = params.cc || "";
  const subject: string = params.subject || "";
  const bodyText: string = params.body || "";

  requireBrowserSession();

  if (!threadId || !to) {
    errorJson("MISSING_PARAM", "threadId and to are required");
  }
  validateId(threadId, "threadId");

  (async () => {
    // Set inside the compose block below, read after it closes. Declared out here
    // deliberately: skills/ is NOT covered by server/tsconfig.json, so a
    // block-scoped variable used after its block would not be caught by tsc --
    // only by gmail-scripts-load.test.ts actually running the script.
    let savedBody = "";
    let openMode = "";
    let autosaveSeen: boolean | null = null;
    let draftRow: DraftListRow | null = null;
    let restoredUnread = false;
    // Evidence trail for the live bug (2026-09-24): the drafted thread still ends up read and
    // restoredUnread:false, and stderr on a successful call is discarded, so this has to travel
    // in the JSON result itself. markResult and friends are set inside restoreUnreadIfNeeded below.
    let markResult: MarkResult | undefined;
    let markCands: string | undefined;
    let markConfirm: string | undefined;
    let markWaitedMs: number | undefined;

    // 1. PROBE the unread state BEFORE the thread is opened (opening it marks it read — that is
    //    the very reason this restore exists: a reply only threads when composed from the thread
    //    view). The probe establishes the held session; the thread itself is opened on the SAME
    //    session, in the SAME call, so nothing else can interleave between "was it unread" and
    //    "mark it read".
    //
    // ONE CALL, ONE PAGE LOAD (2026-11-24, measured live: the probe's load 12.1s, then a second
    // full load of `#all/<id>` 12.5s, then finding and pressing Reply all 6.8s, each round trip
    // ~2.5s before it does anything). The page loaded for the probe is then routed to the thread
    // IN-SPA -- a hash change, exactly as NAV_TO_DRAFTS_SCRIPT switches to #drafts -- and the
    // reply controls are found and pressed in the same call (_replyDraftSteps.ts). The old warning
    // about a reused page leaving the PREVIOUS view up was about page.goto to a bare fragment;
    // here the page was just loaded fresh on the search LIST, which has no subject heading, so
    // the visible `h2.hP` that appears after the hop is the thread we routed to (and its legacy
    // id, when Gmail renders one, must be ours). Until that holds nothing is marked or clicked:
    // the controls we press can only belong to this thread.
    //
    // `#all/<id>`, not `#inbox/<id>` (Ruling R22, 2026-09-24): the inbox route renders
    // nothing for a thread that is no longer in the inbox (live finding, see getThread.ts).
    // Follow-up nudges target exactly those threads -- ones the owner started and got no
    // answer on, or archived after replying. #all resolves every thread, inbox or not, so it
    // is used for every draft, normal and nudge alike.
    // Open the in-thread reply editor — same selectors replyToMessage.ts uses.
    // 20s/15s, not the original 5s: a thread took 19.6s to render on a measured
    // authenticated load. Ceilings, not delays -- they resolve as soon as the
    // selector appears, and this function has a 90s budget. See getThread.ts for
    // the diagnostic trap: a lapsed session also surfaces as a selector timeout.
    // RECIPIENTS COME FROM GMAIL'S OWN "REPLY ALL" (owner decision, 2026-09-09).
    //
    // We used to open a plain Reply and then overwrite To/Cc with the caller's
    // computed list, on the principle of never trusting Gmail's inference. That
    // principle cost more than it bought: verified live, an inline reply's To
    // field is present but 0x0 with its whole ancestor row collapsed, so the
    // fill reliably failed ("click: Timeout ... locator resolved to
    // <input size=0>") AFTER the compose was already open -- which both blocked
    // every draft and risked leaving a stray autosaved compose behind.
    //
    // Gmail's Reply all computes exactly what section 2b specifies: the sender plus
    // everyone on the triggering message's To and Cc, minus the owner. Letting
    // it do that removes the entire recipient-editing surface, and with it the
    // abort paths that could strand a half-written compose.
    //
    // Falls back to plain Reply when no Reply-all control is present, which is
    // Gmail's own behaviour for a single-recipient thread -- there, the two are
    // identical by construction.
    // FINDING "REPLY ALL" (owner, 2026-09-23). Live, a thread with two people
    // in Cc was drafted to the sender alone: Gmail's reply-all control at the
    // foot of a thread is a text link with neither of the attributes this used
    // to look for, so it fell back to plain Reply. The control is found by
    // attribute or by its text, "Reply to all" or "Reply all" (_replyAll.ts,
    // matched against the live element), then through the newest message's
    // "More" menu. When the executor says the thread needs
    // reply-all (requireReplyAll), plain Reply is never the fallback: the script
    // stops before typing anything, so no draft is written without the Cc.
    const requireReplyAll = params.requireReplyAll === true || params.requireReplyAll === "true";
    //
    // REAL INPUT ONLY: each script below only FINDS and MARKS the control; the click is a
    // real click page action on the mark (markThenClick, _gmailPress.ts), and closing a menu
    // that held no reply-all item is a real Escape key press.
    const findReplyAllScript = `(() => {
        const visible = (el) => !!el && el.offsetParent !== null;
        const lastOf = (sel) => { const all = [...document.querySelectorAll(sel)].filter(visible); return all[all.length - 1] || null; };
        const direct = (${findReplyAll.toString()})(document);
        if (direct) { mark(direct, "reply-open"); window.__flockReplyMode = "reply-all"; return JSON.stringify({ step: "direct" }); }
        const more = lastOf('[aria-label="More message options"]') || lastOf('[aria-label="More"]') || lastOf('[data-tooltip="More"]');
        if (more) { mark(more, "reply-open"); window.__flockReplyMode = "menu"; return JSON.stringify({ step: "menu-opened" }); }
        window.__flockReplyMode = "none";
        return JSON.stringify({ step: "none" });
      })()`;
    // A menu without a reply-all item is left as "menu-miss": the caller closes it with Escape.
    const pickMenuItemScript = `(() => {
        if (window.__flockReplyMode !== "menu") return JSON.stringify({ mode: window.__flockReplyMode || "none" });
        const item = (${findReplyAllMenuItem.toString()})(document);
        window.__flockReplyMode = item ? "reply-all" : "menu-miss";
        if (item) mark(item, "reply-menu-item");
        return JSON.stringify({ mode: window.__flockReplyMode });
      })()`;
    const settleReplyModeScript = `(() => {
        const visible = (el) => !!el && el.offsetParent !== null;
        let mode = window.__flockReplyMode || "none";
        if (mode === "menu-miss") mode = "none";
        if (mode === "reply-all") return JSON.stringify({ ok: true, mode });
        if (${requireReplyAll ? "true" : "false"}) return JSON.stringify({ ok: false, mode: "none" });
        const all = [...document.querySelectorAll('[aria-label="Reply"]')].filter(visible);
        const one = all[all.length - 1] || document.querySelector('.T-I-JW[data-tooltip="Reply"]');
        if (one) { mark(one, "reply-plain"); return JSON.stringify({ ok: true, mode: "reply" }); }
        return JSON.stringify({ ok: false, message: "no reply control found" });
      })()`;
    const probeQuery = unreadProbeQuery();
    const sessionResult = await persistentCreate(
      gmailViewUrl(`#search/${urlencode(probeQuery)}`),
      openThreadActions(
        threadId,
        pollInPageScript(searchViewReadyExpr(probeQuery), unreadIdsExpr(), PROBE_POLL_MS),
        findReplyAllScript,
        pickMenuItemScript,
      ),
      { holdLock: true },
    );
    const persistentId: string = sessionResult?.persistentSessionId || "";

    if (!persistentId) {
      errorJson("SESSION_ERROR", "Failed to create persistent session for Gmail reply draft");
    }
    const threadOpen = parseOpenThread(sessionResult?.content);
    const threadWasUnread = wasUnread(threadOpen.probe, threadId);
    const probe = probeSummary(threadOpen.probe);
    let facts: ReplyFacts = {};

    // Evidence trail (2026-09-24): whether the probe even settled and how many unread ids it saw,
    // whether THIS thread was among them, and what the restore click reported (or why it was
    // skipped) — server-side logs this per call so a live "still ends up read" report can be
    // diagnosed without re-running anything. Never replayed from the thread cache (getThread /
    // getThreads write their own copies there; createReplyDraft's result is never cached).
    const unreadDiagNow = (): UnreadDiag => ({
      probeReady: probe.ready,
      probeIds: probe.count,
      wasUnread: threadWasUnread,
      ...(markResult !== undefined ? { markResult } : {}),
      ...(markCands !== undefined ? { markCands } : {}),
      ...(markConfirm !== undefined ? { markConfirm } : {}),
      ...(markWaitedMs !== undefined ? { markWaitedMs } : {}),
    });

    try {
      // R13(b): the thread was already opened above (marking it read) by the time we get here,
      // whichever way this turns out. Shared by every exit that leaves the thread open-and-read —
      // the refusal right below AND the normal success path further down — so an early refusal
      // never silently skips the restore the later, success-only code path already had. Degrades
      // to false rather than take any exit down with it; see the Fix round 1 notes further below
      // on why this MUST use persistentInteractRaw, never persistentInteract.
      const restoreUnreadIfNeeded = async (): Promise<boolean> => {
        if (!threadWasUnread) return false;
        const elapsedMs = Date.now() - startedAt;
        if (elapsedMs > RESTORE_BUDGET_MS) {
          console.error(`[createReplyDraft] skipping unread restore: ${elapsedMs}ms elapsed, past the ${RESTORE_BUDGET_MS}ms restore budget`);
          markResult = "skipped-budget";
          return false;
        }
        try {
          const { httpCode, body } = await persistentInteractRaw(persistentId, [
            { action: "waitForSelector", selector: "h2.hP", delay: RESTORE_WAIT_MS },
            ...MARK_UNREAD_ACTIONS,
          ], false, undefined, gmailViewUrl(`#all/${threadId}`));
          if (httpCode >= 400) {
            markResult = `http-${httpCode}`;
            return false;
          }
          const content = typeof body?.content === "string" ? body.content : "";
          const parsedMark = parseMarkResult(content);
          markResult = parsedMark.marked ? "marked" : "no-control";
          markCands = parsedMark.cands;
          if (parsedMark.confirm) markConfirm = parsedMark.confirm;
          markWaitedMs = parsedMark.waitedMs;
          return parsedMark.marked;
        } catch {
          markResult = "error";
          return false;
        }
      };

      if (!threadOpen.open) {
        // The thread never rendered (or something else is on screen): nothing was pressed or
        // typed. Restore first, exactly as the refusal below does, in case it did open late.
        await restoreUnreadIfNeeded();
        await persistentClose(persistentId).catch(() => {});
        errorJson("BROWSER_ERROR", "The thread did not open in Gmail. Nothing was typed and no draft was written.");
      }
      const menuMissed = threadOpen.mode === "menu-miss";
      // 2. Settle the mode and wait for the editor, in one call (a poll, not a waitForSelector).
      const settled = parseSettleReply((await persistentInteract(persistentId, settleReplyActions(settleReplyModeScript, menuMissed)))?.content);
      const opened = settled.settle;

      if (opened.ok !== true || !settled.editor) {
        // Restore BEFORE closing the session — this exit happens after the thread view already
        // marked the thread read but before the success path's own restore would ever run.
        await restoreUnreadIfNeeded();
        await persistentClose(persistentId).catch(() => {});
        if (requireReplyAll && opened.mode === "none") {
          errorJson("NOT_REPLY_ALL", "Could not open Reply all on this thread, and a plain Reply would leave out people on it. Nothing was typed and no draft was written.");
        }
        errorJson("BROWSER_ERROR", opened.ok === true ? "The reply editor did not open. Nothing was typed." : opened.message || "Could not open a reply on this thread.");
      }
      openMode = typeof opened.mode === "string" ? opened.mode : "";

      // No recipient editing: Gmail's Reply all already set them (see above).
      // NO SUBJECT STEP. Gmail's Reply all already sets the thread's own
      // "Re: ..." subject, which is exactly what the spec asks for (the subject
      // is carried through unchanged, never reworded), so there is nothing to
      // override and `subject` is advisory only.
      //
      // It also could not be done safely. An inline reply renders
      // input[name=subjectbox] but leaves it INVISIBLE, so the click failed with
      // "element is not visible" -- and the `.catch(() => {})` that was supposed
      // to make this step best-effort never ran, because persistentInteract
      // reports failure through errorJson, which calls process.exit(1) rather
      // than throwing. A promise catch cannot swallow an exit: any "best-effort"
      // step built on these helpers actually kills the whole draft.

      // Body
      // A body with a Markdown table is pasted as rich text so the table is real
      // (_bodyHtml.ts); every other body is typed, exactly as before.
      const bodyActions = [
        ...(hasTable(bodyText)
          ? pasteComposeBodyActions(bodyText)
          : [
            { action: "insertText", text: bodyText },
            // Belt-and-braces, NOT the fix. insertText delivers the text and fires
            // `input` but not keydown/keyup, and this pair was once believed to be
            // why Drafts stayed empty -- Gmail supposedly never being told the
            // compose was dirty. That was wrong: the body always saved, and the
            // close step then clicked Gmail's trash (see _composeSave.ts). Proven
            // live to be harmless and it costs nothing, so the real keystrokes
            // stay; a space followed by a backspace leaves the text identical.
            { action: "press", key: "Space" },
            { action: "press", key: "Backspace" },
          ]),
      ];

      // 3. Type, wait for Gmail's own "Draft saved", and read back -- ONE call (2026-11-24: three
      //    round trips, 9.9s live).
      //
      // Wait for GMAIL to say it saved, rather than sleeping a fixed number of
      // seconds and hoping. Its autosave is debounced a couple of seconds after
      // the last input, so something must give it that time before teardown --
      // but a sleep long enough to be safe is also a sleep wasted on every
      // healthy call. Best-effort: a miss is not an error, because the #drafts
      // poll below is what actually decides whether a draft exists.
      //
      // I2: read back what Gmail ACTUALLY holds, while the compose is still
      // open and costs no extra navigation. The caller records this — not the
      // text we sent — as the owner-edit compare baseline, so every later
      // compare is read-vs-read through one transformation and is exact.
      // Storing the sent text instead is what made the compare report
      // "owner-edited" for every multi-paragraph body on an untouched draft.
      // An empty read-back is a reply that was not written: said, never covered with the text we sent.
      //
      // FACTS (2026-11-24): in the same read, who the reply reaches (the compose's own To/Cc,
      // set by Gmail's Reply all) and the newest message's id, sender and time, so the caller
      // need not read the whole thread again to say who the reply reaches. Read only; a half
      // that cannot be read whole is left out and the caller reads the thread as before.
      const write = await persistentInteractRaw(persistentId, [...enterEmptyReplyBoxActions, ...writeBodyActions(bodyActions, waitForDraftSavedScript(12000))]);
      if (stoppedAtHeldDraft(write)) {
        // Gmail reopened a draft already on this thread. It may be the person's own writing, so nothing is typed
        // or changed: the caller gets its text and decides.
        const held = parseHeldDraft((await persistentInteract(persistentId, [readHeldDraftAction]))?.content);
        restoredUnread = await restoreUnreadIfNeeded();
        console.log(JSON.stringify({
          draftId: null,
          threadId,
          existingDraftBody: extractDraftBody(held.html),
          existingDraftOnlyText: held.onlyText,
          existingDraftSeen: held.seen,
          restoredUnread,
          unreadDiag: unreadDiagNow(),
          reason: "Gmail already holds a draft on this thread, so nothing was typed or changed.",
        }));
        return;
      }
      checkBrowserFetchError(write.httpCode, write.body, "BROWSER_ERROR", "Persistent session interaction");
      const written = parseWriteBody(write.body?.content);
      autosaveSeen = written.autosaveSeen;
      const bodyAsSaved = written.html ? extractDraftBody(written.html) : "";
      if (!bodyAsSaved) {
        await restoreUnreadIfNeeded();
        await persistentClose(persistentId).catch(() => {});
        errorJson("BROWSER_ERROR", "The reply box did not hold the text after it was typed, so the reply was not saved.");
      }
      facts = replyFactsFrom(written.facts);

      // 4. Commit and confirm (confirmDraftRow): the click-away and #drafts in one call.
      //
      // Finish the compose — NEVER Send, and never Discard either.
      //
      // The old lookup here ended in `.og.T-I-J3`, which is not a save control
      // at all: it is Gmail's Discard draft trash. An inline reply has neither
      // of the two real save-and-close affordances, so every reply fell through
      // to it, and the script deleted the draft it had just saved. Gmail's own
      // snackbar said so -- "Draft discarded. Undo". That single click is the
      // whole bug; see _composeSave.ts for the live evidence.
      //
      // An inline reply needs no close click. Gmail has already autosaved it
      // (we waited for it to say so above), exactly as it does for a person who
      // types and then clicks away.
      savedBody = bodyAsSaved;

      // Prove the draft exists BEFORE this session dies (see confirmDraftRow). Its first
      // attempt carries the click-away (SAVE_AND_CLOSE_ACTIONS) itself.
      draftRow = await confirmDraftRow(persistentId, threadId);

      // Put the thread's unread state BACK the way the probe found it, still inside this same
      // held session. confirmDraftRow left the page on #drafts, so go back to the thread first.
      // A failed restore never fails the draft write -- it just leaves the thread read, which is
      // no worse than today's behaviour.
      //
      // Fix round 1 (Critical): this MUST use persistentInteractRaw, never persistentInteract.
      // persistentInteract calls errorJson on an HTTP >= 400, and errorJson calls process.exit(1)
      // -- a catch around it is dead code. The draft is already saved and confirmed by this point;
      // exiting here means no success JSON, `finally`'s persistentClose never runs, and
      // invalidateCachedThread/rememberDraftThread below never fire, so a caller that sees no
      // response retries and makes a DUPLICATE draft. A slow restore must degrade to
      // restoredUnread:false, never take the whole write down with it.
      //
      // Fix round 1 (Important #3): skipped outright once too much of the 90s SLOW_SKILL_TIMEOUT_MS
      // ceiling is already spent -- the draft's own success matters far more than restoring unread.
      // (Budget/skip logic now lives in restoreUnreadIfNeeded, shared with the early-refusal exit
      // above — R13(b).)
      restoredUnread = await restoreUnreadIfNeeded();
    } finally {
      await persistentClose(persistentId).catch(() => {});
    }

    // A draft was composed on this thread, so its cached copy (whose hasDraft is now stale) must go —
    // even when the row could not be confirmed below, the compose did happen. When the draft id is
    // known, record draft->thread so a later updateDraft/sendDraft/discardDraft can drop this thread.
    const draftId = draftRow ? draftRow.draftId : null;
    invalidateCachedThread(threadId, "createReplyDraft");
    if (draftId) rememberDraftThread(draftId, threadId);

    if (!draftId) {
      // A usable failure, never a lie: the draft may have been composed but
      // its row hasn't shown up in #drafts yet — the caller must be able to
      // tell that apart from an actual failure, so this returns normally
      // (never throws / errorJson) with draftId: null and a reason.
      console.log(JSON.stringify({
        draftId: null,
        threadId,
        bodyAsSaved: savedBody,
        replyMode: openMode,
        autosaveConfirmed: autosaveSeen,
        restoredUnread,
        unreadDiag: unreadDiagNow(),
        reason: autosaveSeen === false
          ? "Gmail never showed its 'Draft saved' confirmation, and no row appeared in #drafts within 5 attempts (1s apart): the reply was probably not saved."
          : "Draft was composed but its row did not appear in #drafts within 3 attempts (2s apart): it may still be indexing.",
      }));
      return;
    }
    // draftMessageId is the draft's OWN id (see _draftRows.ts). The platform
    // records it so a later call can ask "is the draft on this thread still the
    // one we wrote?" -- a question `draftId` cannot answer, because it is the
    // thread's id and a thread can hold more than one draft.
    console.log(JSON.stringify({
      draftId,
      draftMessageId: draftRow?.draftMessageId || "",
      threadId,
      bodyAsSaved: savedBody,
      replyMode: openMode,
      restoredUnread,
      unreadDiag: unreadDiagNow(),
      ...facts,
    }));
  })();
}
