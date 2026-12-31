// markRead.ts: opens the thread, which is what marks it read, then looks at Gmail's own list to see that it did.
//
// Gmail sends the change after the message shows, and a page closed before that drops it. So the page is given time to send
// it, and the answer comes from a list Gmail loads anew: "marked" is only said of a thread that list shows as read.

import {
  errorJson,
  requireBrowserSession,
  validateId,
  persistentCreate,
  persistentClose,
} from "../../_shared/_google_helpers";
import { gmailViewUrl } from "./_gmailNav";
import { readSearch } from "./_searchRead";
import { invalidateCachedThreadForMessage } from "./_threadCache";
import { readStateExpr, readStateOf, subjectQuery } from "./_unreadState";

const params = JSON.parse(process.env.SKILL_PARAMS || "{}");
const messageId: string = params.messageId || "";

requireBrowserSession();

if (!messageId) {
  errorJson("MISSING_PARAM", "messageId is required");
}
validateId(messageId, "messageId");

const OPEN_WAIT_MS = 20_000;
/** What Gmail gets to send the change before the page goes: as after "Mark as unread" (_unreadState.ts). */
const SEND_WAIT_MS = 1_500;

const SUBJECT_EXPR = "document.querySelector('h2.hP')?.textContent?.trim() || ''";

/** Opens the thread and gives Gmail time to mark it; its subject. A thread that never shows ends the script. */
async function openThread(): Promise<string> {
  let psId = "";
  try {
    const opened = await persistentCreate(gmailViewUrl(`#all/${messageId}`), [
      { action: "waitForSelector", selector: ".a3s.aiL", delay: OPEN_WAIT_MS },
      { action: "wait", delay: SEND_WAIT_MS },
      { action: "evaluate", script: SUBJECT_EXPR },
    ]);
    psId = opened?.persistentSessionId || "";
    return String(opened?.content ?? "");
  } finally {
    if (psId) await persistentClose(psId).catch(() => {});
  }
}

(async () => {
  const subject = await openThread();
  // The read/unread flag may have changed; drop any cached copy so the next read reflects it. Swallowed fs-only.
  invalidateCachedThreadForMessage(messageId, "markRead");

  const { ready, result } = await readSearch(subjectQuery(subject), readStateExpr());
  const state = ready ? readStateOf(result, messageId) : "unknown";
  if (state === "unread") errorJson("NOT_MARKED", "The email was opened, but Gmail still shows it as unread. Try again.");
  const message = state === "read" ? "Marked as read" : "Email opened, which marks it as read, but Gmail's list could not be checked to confirm it";
  console.log(JSON.stringify({ ok: true, confirmed: state === "read", message, subject }));
})();
