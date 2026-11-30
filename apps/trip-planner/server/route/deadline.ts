// The one answer deadline, read by the server (route and days asks) and by the page (its waiting buttons). No imports, so the
// page can take it without the server's code.

/** How long the agent has to answer a Find or a Book before the row reads no_answer. */
export const ANSWER_DEADLINE_MIN = 10;
