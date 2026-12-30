// An unsent draft is not a message. Gmail's print view, which every thread read uses, shows the thread's unsent draft as
// its newest message, written by the person and with no sign that it was never sent (live 2026-12-30: "you replied" was
// told of a draft, its text became a calendar event, and a draft of this app's own could close its own card).
//
// So when a read's newest message is the person's own, and only then, Gmail is asked whether that message is a draft. A
// draft elsewhere on the thread does not count: the newest message was sent then. If it is one, it is set aside: whoever uses the read sees the mail that was really sent, and the draft by itself.
import { isOwnMessage, type OwnAddresses } from "./lib/own-message";

export interface UnsentDraft { body: string }

/** Is the thread's newest message an unsent draft? Null when Gmail could not say. */
export type DraftLookup = (threadId: string) => Promise<boolean | null>;

type Exec = (functionName: string, params: Record<string, unknown>) => Promise<{ ok: boolean; data?: unknown }>;

const parsed = (data: unknown): any => {
  if (typeof data !== "string") return data;
  try { return JSON.parse(data); } catch { return null; }
};

async function answer(exec: Exec, functionName: string, params: Record<string, unknown>): Promise<any> {
  try {
    const r = await exec(functionName, params);
    return r.ok ? parsed(r.data) : null;
  } catch { return null; }
}

/** For one thread. The connector names the draft's own message only while it is the thread's newest. */
export const draftOnThread = (exec: Exec): DraftLookup => async (threadId) => {
  const found = await answer(exec, "findDraftForThread", { threadId });
  if (!found || !("draftId" in found)) return null;
  if (!found.draftId) return false;
  return found.draftMessageId ? true : null;
};

/** For a run over many threads: Gmail's drafts are listed once, when the first thread asks, and a thread on the list is looked
 *  at by itself. */
export function draftsInMailbox(exec: Exec): DraftLookup {
  let list: Promise<any> | null = null;
  return async (threadId) => {
    list ??= answer(exec, "listDraftThreads", {});
    const drafts = await list;
    if (!Array.isArray(drafts?.threadIds)) return null;
    return drafts.threadIds.includes(threadId) ? draftOnThread(exec)(threadId) : drafts.complete === true ? false : null;
  };
}

/** Only a read whose newest message is the person's own can end in a draft of theirs. A lone message is left as it is. */
export function mayEndInDraft(read: unknown, own: OwnAddresses): boolean {
  const messages = (read as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(messages) || messages.length < 2) return false;
  const newest = messages[messages.length - 1];
  return !!newest && typeof newest === "object" && isOwnMessage(newest, own);
}

/**
 * The read without its unsent draft, and the draft; the read as it came, and null, when it holds none or Gmail could not
 * say. `hasDraft` is set on a read a draft was taken from. `read` must be fresh.
 */
export async function setDraftAside<T>(read: T, threadId: string, own: OwnAddresses, isDraft: DraftLookup): Promise<{ read: T; draft: UnsentDraft | null }> {
  if (!mayEndInDraft(read, own) || (await isDraft(threadId)) !== true) return { read, draft: null };
  const messages = (read as unknown as { messages: any[] }).messages;
  const newest = messages[messages.length - 1];
  return {
    read: { ...read, messages: messages.slice(0, -1), hasDraft: true },
    draft: { body: typeof newest.body === "string" ? newest.body.trim() : "" },
  };
}
