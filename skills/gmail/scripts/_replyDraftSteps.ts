// createReplyDraft's browser steps, batched into as few round trips as the write allows (owner, 2026-11-24).
//
// Measured live (2026-11-24, one createReplyDraft = 63 s): every round trip to the browser costs ~2.5 s
// before it does anything, and the write made eleven of them, two of them full Gmail page loads (~12 s
// each). This module holds the batched steps; createReplyDraft.ts drives them. What each step proves is
// unchanged:
//
//  1. OPEN: the unread probe still runs BEFORE the thread opens (opening marks it read), in the same
//     held session, and the thread is then opened IN-SPA (a hash change, exactly what NAV_TO_DRAFTS_SCRIPT
//     does for #drafts) instead of a second full page load. The page was freshly loaded on the search
//     list, which has no `h2.hP`, so the first visible subject heading after the hop IS the thread we
//     routed to; its data-legacy-thread-id, when Gmail renders one, must also be ours. Nothing is looked
//     for or clicked until that holds (THREAD_OPEN_FLAG).
//  2. COMMIT + CONFIRM: no fixed 2 s sleep after the click-away. Switching to #drafts is itself the
//     click-away that commits an inline reply (confirmDraftRow's history), and the #drafts poll waits for
//     the draft's OWN row, not merely a settled list, so it waits exactly as long as the save takes.
//  3. FACTS: while the compose is open, the reply's own To/Cc (what Gmail's Reply all actually put on it)
//     and the newest message's sender and time are read, so the caller need not read the thread again.
//
// A LEAF MODULE, no entrypoint (same rule as _draftRows.ts): importing createReplyDraft.ts would run it.

import { composeFrom } from "../../_shared/_gmail-sender";
import { pollInPageScript, DRAFTS_VIEW_READY_EXPR, NAV_TO_DRAFTS_SCRIPT } from "./_gmailNav";
import { DRAFT_ROWS_EXPR } from "./_draftRows";
import { MARK_JS, clickTarget } from "../../_shared/_realInput";
import { isOnScreen, markThenClick } from "./_gmailPress";
import { SAVE_AND_CLOSE_ACTIONS } from "./_composeSave";

/** The thread's reply controls: present only once the thread view has rendered. */
export const REPLY_CONTROL_SELECTOR = `[aria-label="Reply"],[aria-label="Reply all"],.T-I-JW[data-tooltip="Reply"]`;
/** The inline reply's editor. */
export const REPLY_EDITOR_SELECTOR = `div[aria-label*="Message"][contenteditable=true]`;

/**
 * In-page: the reply's own editor, or null while it is not on screen. For a second or two after Reply is pressed,
 * Gmail's "Suggested reply" box stands above the real one (seen live 2026-12-30), so the first message box on the
 * page may be Gmail's own text, not the reply. The reply's is the one alone in a compose with a recipient line.
 */
export const REPLY_BOX_EXPR = `(function(){
  var boxes = Array.prototype.slice.call(document.querySelectorAll(${JSON.stringify(REPLY_EDITOR_SELECTOR)})).filter(${isOnScreen.toString()});
  return boxes.filter(function (box) {
    var compose = box.parentElement;
    while (compose && !compose.querySelector('[name="to"]')) compose = compose.parentElement;
    return !!compose && !compose.querySelector('h2.hP') && boxes.every(function (other) { return other === box || !compose.contains(other); });
  })[0] || null;
})()`;

/**
 * In-page function `(el, box) => boolean`: is this element of the reply box Gmail's own, not something a person wrote?
 * What a person writes there can be selected; Gmail makes its own hint in an empty box ("Press / for Help me write",
 * live 2026-12-30) unselectable, so that is what tells them apart, in any language.
 */
const GMAILS_OWN_FN = `function (el, box) {
  var unselectable = function (e) { return getComputedStyle(e).getPropertyValue('user-select') === 'none'; };
  // In a box that is unselectable itself it tells nothing apart: everything counts as a person's.
  if (unselectable(box)) return false;
  for (; el && el !== box; el = el.parentElement) if (unselectable(el)) return true;
  return false;
}`;

/** In-page: the reply box's HTML without what is Gmail's own in it. */
const WRITTEN_HTML_EXPR = `(function(){
  var box = ${REPLY_BOX_EXPR}, copy = box.cloneNode(true), gmailsOwn = ${GMAILS_OWN_FN};
  var copies = copy.querySelectorAll('*');
  Array.prototype.forEach.call(box.querySelectorAll('*'), function (el, i) { if (gmailsOwn(el, box)) copies[i].remove(); });
  return copy.innerHTML;
})()`;

/** Gmail reopened a draft already on the thread: its HTML, whether it is nothing but plain words, and what showed it
 *  (never its text): "words:<count> in <where>", "image", "attachment". */
export interface HeldDraft { html: string; onlyText: boolean; seen: string }

/**
 * In-page: the draft the reply editor already holds, or null for an empty reply. Gmail's Reply reopens a draft
 * left on the thread, and typing there joins the two texts (live 2026-12-29). Only what a person can SEE in the
 * box counts: an empty reply has hidden fields and hidden text of Gmail's own (live 2026-12-30: an empty reply was
 * refused as a draft). Gmail's signature, its writing hint and the quoted mail (the block right after its "On ... wrote:" line) are
 * not the draft's words; any other block, and an answer between the quoted lines, are. `onlyText` is false for
 * anything its plain text would not show (an image, an attachment, formatting, a named link), for any quoted or
 * indented block (an answer typed inside one cannot be told from it), and when the compose around the editor cannot
 * be found.
 */
export const HELD_DRAFT_EXPR = `(function(){
  var onScreen = ${isOnScreen.toString()};
  var editor = ${REPLY_BOX_EXPR};
  if (!editor) return null;
  var NOT_OWN = '.gmail_attr + blockquote, .gmail_attr, .gmail_signature, .gmail_signature_prefix, [data-smartmail="gmail_signature"]';
  var gmailsOwn = ${GMAILS_OWN_FN};
  var written = function (el) { var x = el.closest(NOT_OWN); return !(x && editor.contains(x)); };
  var own = function (el) { return written(el) && onScreen(el); };
  // The words' own box: their parent may have none while they show (display:contents, height:0).
  var shown = function (n) {
    var r = document.createRange(); r.selectNodeContents(n);
    var box = r.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && getComputedStyle(n.parentElement).visibility !== 'hidden';
  };
  var pathOf = function (el) {
    var path = [];
    for (; el && el !== editor; el = el.parentElement) path.unshift(el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).slice(0, 40) : ''));
    return path.slice(-4).join('>') || 'editor';
  };
  var squash = function (s) { return String(s || '').replace(/[\\s\\u200b-\\u200f\\u2060\\ufeff]+/g, ''); };
  var count = 0, where = '';
  var texts = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  for (var n = texts.nextNode(); n; n = texts.nextNode()) {
    var w = squash(n.data);
    // A line of two dashes alone is the mark above a signature.
    if (!w || w === '--' || !written(n.parentElement) || gmailsOwn(n.parentElement, editor) || !shown(n)) continue;
    count += w.length;
    if (!where) where = pathOf(n.parentElement);
  }
  var all = function (sel, root) { return Array.prototype.slice.call(root.querySelectorAll(sel)); };
  var image = all('img', editor).some(own);
  var compose = editor.parentElement;
  while (compose && !compose.querySelector('[name="to"]')) compose = compose.parentElement;
  var attached = !!compose && all('.dL .vI, [aria-label^="Attachment:"]', compose).some(function (el) { return onScreen(el) && squash(el.textContent); });
  if (!count && !image && !attached) return null;
  var named = all('a[href]', editor).some(function (a) { return own(a) && a.getAttribute('href').indexOf(squash(a.textContent)) < 0; });
  var rich = image || all('b, strong, i, em, u, ul, ol', editor).some(own) || !!editor.querySelector('blockquote');
  var seen = [count ? 'words:' + count + ' in ' + where : '', image ? 'image' : '', attached ? 'attachment' : ''].filter(Boolean).join(', ');
  return { html: editor.innerHTML, onlyText: !!compose && !attached && !named && !rich, seen: seen };
})()`;

const HELD_DRAFT_MARKER = "FLOCK_DRAFT_HELD";
const REPLY_BOX_TARGET = "reply-box";
/**
 * Lead the typing's own action list: find the reply's box, throw when it holds a draft (or is gone), so nothing after
 * runs, and click into that very box.
 */
export const enterEmptyReplyBoxActions = [
  { action: "evaluate", script: `(function(){
  ${MARK_JS}
  if (!flockMark(${JSON.stringify(REPLY_BOX_TARGET)}, ${REPLY_BOX_EXPR})) throw new Error("The reply box is not on screen. Nothing was typed.");
  if (${HELD_DRAFT_EXPR}) throw new Error(${JSON.stringify(HELD_DRAFT_MARKER)});
  return true;
})()` },
  clickTarget(REPLY_BOX_TARGET),
];
export const readHeldDraftAction = { action: "evaluate", script: `JSON.stringify(${HELD_DRAFT_EXPR})` };

/** Did the write stop at a held draft? */
export function stoppedAtHeldDraft(step: { httpCode: number; body: any }): boolean {
  return step.httpCode >= 400 && String(step.body?.message ?? step.body?.error ?? "").includes(HELD_DRAFT_MARKER);
}

/** readHeldDraftAction's answer. An unreadable one is a draft with no known text: never the caller's own. */
export function parseHeldDraft(content: unknown): HeldDraft {
  try {
    const v = JSON.parse(typeof content === "string" ? content : "null");
    return { html: typeof v?.html === "string" ? v.html : "", onlyText: v?.onlyText === true, seen: typeof v?.seen === "string" ? v.seen : "" };
  } catch {
    return { html: "", onlyText: false, seen: "" };
  }
}

const PROBE_KEY = "__flockUnreadProbe";
/** Set in the page once the thread view is proven to be ours; every later step checks it. */
export const THREAD_OPEN_FLAG = "__flockThreadOpen";
const SAVED_KEY = "__flockDraftSaved";
const STEP_RESULT_KEY = "__flockStepResult";

/** Gmail's legacy thread ids are hex; anything else is refused before it reaches a page script. */
function assertThreadId(threadId: string): void {
  if (!/^[A-Za-z0-9_-]+$/.test(threadId)) throw new Error(`invalid threadId: ${threadId}`);
}

/** In-page: route the current Gmail page to the thread, in-SPA. */
export function hopToThreadScript(threadId: string): string {
  assertThreadId(threadId);
  return `(() => { location.hash = ${JSON.stringify(`#all/${threadId}`)}; return 'nav'; })()`;
}

/**
 * In-page: the thread view for `threadId` is on screen and its reply controls have rendered. Gmail may
 * rewrite the id in the hash to its newer form once routed, so the hash is only required to be a thread
 * route under #all; the heading's own legacy id, when present, must be ours.
 */
export function threadOpenExpr(threadId: string): string {
  assertThreadId(threadId);
  return `(function(){
  if (location.hash.indexOf('#all/') !== 0) return false;
  var h = Array.prototype.slice.call(document.querySelectorAll('h2.hP')).filter(function (el) {
    var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0;
  })[0];
  if (!h) return false;
  var legacy = h.getAttribute('data-legacy-thread-id');
  if (legacy && legacy !== ${JSON.stringify(threadId)}) return false;
  return !!document.querySelector(${JSON.stringify(REPLY_CONTROL_SELECTOR)});
})()`;
}

/** Wrap a find-and-mark script so it marks nothing unless the thread is proven open. */
function onlyInOpenThread(script: string, refused: string): string {
  return `(window.${THREAD_OPEN_FLAG} === true ? ${script} : ${JSON.stringify(refused)})`;
}

/**
 * Step 1, the session-opening call's page actions: the unread probe (its result kept in the page), the
 * in-SPA hop to the thread, the wait for the thread to render (a poll: a timeout is an answer, never a
 * throw, so the probe can never fail the call it rides on), then Reply all found and pressed exactly as
 * before (direct control, else the newest message's menu). The last action answers
 * `{ probe, open, mode }`: `probe` is the poll result unreadIdsFrom/wasUnread parse.
 */
export function openThreadActions(
  threadId: string, probeScript: string, findReplyAllScript: string, pickMenuItemScript: string, openWaitMs = 20_000,
) {
  return [
    { action: "evaluate", script: `(async () => { window.${PROBE_KEY} = await ${probeScript}; return window.${PROBE_KEY}; })()` },
    { action: "evaluate", script: hopToThreadScript(threadId) },
    {
      action: "evaluate",
      script: `(async () => { const r = JSON.parse(await ${pollInPageScript(threadOpenExpr(threadId), "true", openWaitMs)}); window.${THREAD_OPEN_FLAG} = r.ready === true; window.__flockReplyMode = "none"; return JSON.stringify(r); })()`,
    },
    ...markThenClick("reply-open", onlyInOpenThread(findReplyAllScript, JSON.stringify({ step: "not-open" }))),
    { action: "wait", delay: 800 },
    ...markThenClick("reply-menu-item", onlyInOpenThread(pickMenuItemScript, JSON.stringify({ mode: "none" }))),
    {
      action: "evaluate",
      script: `JSON.stringify({ probe: window.${PROBE_KEY} || null, open: window.${THREAD_OPEN_FLAG} === true, mode: window.__flockReplyMode || "none" })`,
    },
  ];
}

/** Step 1's answer, never throwing: an unparseable one is "not open", with no probe. */
export function parseOpenThread(content: unknown): { probe: string | null; open: boolean; mode: string } {
  try {
    const v = JSON.parse(typeof content === "string" ? content : "{}") || {};
    return { probe: typeof v.probe === "string" ? v.probe : null, open: v.open === true, mode: typeof v.mode === "string" ? v.mode : "none" };
  } catch {
    return { probe: null, open: false, mode: "none" };
  }
}

/**
 * Step 2: settle the reply mode (Escape first when the menu held no reply-all item), press plain Reply
 * when that is allowed, and wait for the editor, in one call. Answers `{ settle, editor }`: `settle` is
 * the settle script's own JSON, `editor` whether the reply editor is on screen.
 */
export function settleReplyActions(settleReplyModeScript: string, menuMissed: boolean, editorWaitMs = 15_000) {
  const editorUp = `!!${REPLY_BOX_EXPR}`;
  // Stop waiting at once when the settle step refused: there is no editor coming.
  const doneExpr = `(function(){ var s = {}; try { s = JSON.parse(window.${STEP_RESULT_KEY} || "{}"); } catch (e) {} return s.ok !== true || ${editorUp}; })()`;
  return [
    ...(menuMissed ? [{ action: "press", key: "Escape" }] : []),
    ...markThenClick("reply-plain", onlyInOpenThread(settleReplyModeScript, JSON.stringify({ ok: false, message: "the thread did not open" }))),
    { action: "evaluate", script: pollInPageScript(doneExpr, "true", editorWaitMs) },
    { action: "evaluate", script: `JSON.stringify({ settle: (function(){ try { return JSON.parse(window.${STEP_RESULT_KEY} || "{}"); } catch (e) { return {}; } })(), editor: ${editorUp} })` },
  ];
}

export function parseSettleReply(content: unknown): { settle: Record<string, any>; editor: boolean } {
  try {
    const v = JSON.parse(typeof content === "string" ? content : "{}") || {};
    return { settle: v.settle && typeof v.settle === "object" ? v.settle : {}, editor: v.editor === true };
  } catch {
    return { settle: {}, editor: false };
  }
}

/**
 * In-page, with the reply compose open: who Gmail's reply reaches (the recipient chips of the compose
 * that holds the editor, by field) and the thread's newest message (the last rendered message with a
 * sender and a date: a compose has neither). Read only; nothing is clicked or expanded.
 */
export const REPLY_FACTS_EXPR = `(function(){
  var editor = ${REPLY_BOX_EXPR};
  var root = null;
  for (var n = editor ? editor.parentElement : null; n && n !== document.body; n = n.parentElement) {
    if (n.querySelector('[name="to"]')) { root = n; break; }
  }
  var addrRe = /[^\\s<>,;"']+@[^\\s<>,;"']+/;
  var collect = function (kind) {
    var out = [];
    var add = function (s) { var m = String(s || '').match(addrRe); var a = m ? m[0].toLowerCase() : ''; if (a && out.indexOf(a) < 0) out.push(a); };
    if (!root) return out;
    root.querySelectorAll('[name="' + kind + '"]').forEach(function (box) {
      if (box.tagName === 'INPUT' || box.tagName === 'TEXTAREA') { String(box.value || '').split(',').forEach(add); return; }
      box.querySelectorAll('[data-hovercard-id]').forEach(function (c) { add(c.getAttribute('data-hovercard-id')); });
      box.querySelectorAll('[email]').forEach(function (c) { add(c.getAttribute('email')); });
    });
    return out;
  };
  var raw = Array.prototype.slice.call(document.querySelectorAll('.adn.ads, div[role="listitem"]'));
  var msgs = raw.filter(function (el) { return !raw.some(function (o) { return o !== el && o.contains(el); }); })
    .filter(function (el) { return el.querySelector('.gD[email]') && el.querySelector('.g3'); });
  var last = msgs[msgs.length - 1] || null;
  var newest = null;
  if (last) {
    var sender = last.querySelector('.gD[email]');
    var dateEl = last.querySelector('.g3');
    var idEl = last.hasAttribute('data-legacy-message-id') ? last : last.querySelector('[data-legacy-message-id]');
    newest = {
      id: idEl ? (idEl.getAttribute('data-legacy-message-id') || '') : '',
      fromEmail: sender.getAttribute('email') || '',
      fromName: (sender.textContent || '').trim(),
      date: (dateEl.getAttribute('title') || dateEl.textContent || '').trim()
    };
  }
  return { composeFound: !!root, to: collect('to'), cc: collect('cc'), bcc: collect('bcc'), newest: newest };
})()`;

/**
 * Step 3: type the body, wait for Gmail's own "Draft saved", then read back what Gmail holds and the
 * reply's facts, in one call. Answers `{ saved, html, facts }` (`saved`: the wait script's JSON or null;
 * `html`: the reply box's own, without Gmail's writing hint; `facts`: REPLY_FACTS_EXPR's object or null).
 */
export function writeBodyActions(bodyActions: any[], waitForSavedScript: string) {
  return [
    ...bodyActions,
    { action: "evaluate", script: `(async () => { window.${SAVED_KEY} = await ${waitForSavedScript}; return window.${SAVED_KEY}; })()` },
    {
      action: "evaluate",
      script: `JSON.stringify({ saved: window.${SAVED_KEY} || null, html: (function(){ try { return ${WRITTEN_HTML_EXPR}; } catch (e) { return ''; } })(), facts: (function(){ try { return ${REPLY_FACTS_EXPR}; } catch (e) { return null; } })() })`,
    },
  ];
}

export function parseWriteBody(content: unknown): { autosaveSeen: boolean | null; html: string; facts: unknown } {
  try {
    const v = JSON.parse(typeof content === "string" ? content : "{}") || {};
    let autosaveSeen: boolean | null = null;
    try { autosaveSeen = typeof v.saved === "string" ? JSON.parse(v.saved)?.saved === true : null; } catch { autosaveSeen = null; }
    return { autosaveSeen, html: typeof v.html === "string" ? v.html : "", facts: v.facts ?? null };
  } catch {
    return { autosaveSeen: null, html: "", facts: null };
  }
}

export interface ReplyFacts {
  /** Who the reply reaches, as Gmail's compose holds it: bare, lower-cased addresses. Absent when unread. */
  reply?: { to: string[]; cc: string[]; bcc: string[] };
  /** The thread's newest message when the reply was composed (the one Reply all answers). */
  newestMessage?: { id: string; from: string; date: string };
}

const isAddress = (s: unknown): s is string => typeof s === "string" && /^[^\s@<>]+@[^\s@<>]+$/.test(s);
const addresses = (v: unknown): string[] | null => (Array.isArray(v) && v.every(isAddress) ? (v as string[]) : null);

/**
 * REPLY_FACTS_EXPR's object -> what createReplyDraft returns. Each half only when it was read whole:
 * `reply` needs the compose found and at least one To; `newestMessage` a sender address and a date. A
 * caller treats a missing half as "read the thread yourself", never as "nobody".
 */
export function replyFactsFrom(raw: unknown): ReplyFacts {
  const out: ReplyFacts = {};
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, any>;
  const to = addresses(r.to), cc = addresses(r.cc), bcc = addresses(r.bcc ?? []);
  if (r.composeFound === true && to && to.length > 0 && cc && bcc) out.reply = { to, cc, bcc };
  const n = r.newest;
  if (n && typeof n === "object" && isAddress(n.fromEmail) && typeof n.date === "string" && n.date.trim()) {
    out.newestMessage = {
      id: typeof n.id === "string" ? n.id : "",
      from: composeFrom(n.fromEmail, typeof n.fromName === "string" ? n.fromName : ""),
      date: n.date.trim(),
    };
  }
  return out;
}

/** In-page: #drafts is on screen, settled, and holds this thread's row. */
export function draftRowReadyExpr(threadId: string): string {
  assertThreadId(threadId);
  return `(function(){
  if (!(${DRAFTS_VIEW_READY_EXPR})) return false;
  return (${DRAFT_ROWS_EXPR}).some(function (r) { return r.threadId === ${JSON.stringify(threadId)}; });
})()`;
}

/**
 * Step 4, first attempt: click away from the compose (SAVE_AND_CLOSE_ACTIONS: a real save control, else
 * the subject heading, never the trash), switch to #drafts, and poll until the thread's draft row shows,
 * returning the rows either way. Later attempts are confirmDraftRowActions with `commit` false.
 */
export function confirmDraftRowActions(threadId: string, waitMs: number, commit: boolean) {
  return [
    ...(commit ? SAVE_AND_CLOSE_ACTIONS : []),
    { action: "evaluate", script: NAV_TO_DRAFTS_SCRIPT },
    { action: "evaluate", script: pollInPageScript(draftRowReadyExpr(threadId), DRAFT_ROWS_EXPR, waitMs) },
  ];
}
