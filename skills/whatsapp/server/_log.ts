/**
 * WhatsApp connector: what it writes to its log (stderr). Never an error's text or stack: they can hold a word of a
 * message, a phone number, a WhatsApp id or a part of a key. Only what failed, the error's kind, and its code.
 */

/** A code that says nothing of the data: an HTTP or WhatsApp status, or a fixed name (ENOSPC). */
const isPlainCode = (code: unknown): code is string | number =>
  typeof code === "number" ? Number.isInteger(code) && code >= 100 && code <= 999 : typeof code === "string" && /^[A-Z][A-Z_]{2,40}$/.test(code);

/** An error's kind, and its code when it has a plain one: "TypeError", "Error 429". */
export function errorKind(e: unknown): string {
  if (!(e instanceof Error)) return "unknown";
  const { code, output, data } = e as { code?: unknown; output?: { statusCode?: unknown }; data?: unknown };
  return [e.name, [code, data, output?.statusCode].find(isPlainCode)].filter(Boolean).join(" ");
}

/** One line for something that failed. */
export function logFailure(what: string, e: unknown): void {
  console.error(`[whatsapp] ${what}: ${errorKind(e)}`);
}
