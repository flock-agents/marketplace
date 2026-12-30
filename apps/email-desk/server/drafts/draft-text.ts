// Comparing a draft's text with what Gmail shows for it. Pure.

/**
 * Same text as far as a draft goes: line endings, trailing spaces, surrounding blank lines and blank-line runs aside
 * (Gmail reads a typed blank line back as two newlines), plus the reply attribution line ("On …, … wrote:") Gmail can
 * leave after the body.
 */
export function sameDraftText(approved: string, held: string): boolean {
  const a = normalizeDraftText(approved);
  const h = normalizeDraftText(held);
  if (a === h) return true;
  return h.startsWith(`${a}\n`) && ATTRIBUTION_LINE.test(h.slice(a.length).trim());
}

const ATTRIBUTION_LINE = /^On [^\n]*wrote:$/;

function normalizeDraftText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{2,}/g, "\n\n")
    .trim();
}
