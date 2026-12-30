// An unsent draft is not a message. Gmail's print view, which every thread read uses, shows the thread's unsent draft as
// its newest message, written by the person and with no sign that it was never sent (live 2026-12-30: "you replied" was
// told of a draft, its text became a calendar event, and a draft of this app's own could close its own card).
//
// So when a read's newest message is the person's own, and only then, Gmail is asked whether the thread holds a draft. If
// it does, that message is set aside: whoever uses the read sees the mail that was really sent, and the draft by itself.
import { isOwnMessage, type OwnAddresses } from "./lib/own-message";

export interface UnsentDraft { body: string }

/** Does Gmail hold a draft on this thread? Null when it could not say. */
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

/** For one thread. */
export const draftOnThread = (exec: Exec): DraftLookup => async (threadId) => {
  const found = await answer(exec, "findDraftForThread", { threadId });
  return found && "draftId" in found ? !!found.draftId : null;
};

/** For a run over many threads: Gmail's drafts are listed once, when the first thread asks. */
export function draftsInMailbox(exec: Exec): DraftLookup {
  let list: Promise<any> | null = null;
  return async (threadId) => {
    list ??= answer(exec, "listDraftThreads", {});
    const drafts = await list;
    if (!Array.isArray(drafts?.threadIds)) return null;
    return drafts.threadIds.includes(threadId) ? true : drafts.complete === true ? false : null;
  };
}

/**
 * The read without its unsent draft, and the draft; the read as it came, and null, when it holds none or Gmail could not
 * say. `hasDraft` is set on a read a draft was taken from. A thread that is nothing but a draft is left as it is.
 */
export async function setDraftAside<T>(read: T, threadId: string, own: OwnAddresses, hasDraft: DraftLookup): Promise<{ read: T; draft: UnsentDraft | null }> {
  const messages = (read as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(messages) || messages.length < 2) return { read, draft: null };
  const newest = messages[messages.length - 1];
  if (!newest || typeof newest !== "object" || !isOwnMessage(newest, own)) return { read, draft: null };
  if ((await hasDraft(threadId)) !== true) return { read, draft: null };
  return {
    read: { ...read, messages: messages.slice(0, -1), hasDraft: true },
    draft: { body: typeof newest.body === "string" ? newest.body.trim() : "" },
  };
}
