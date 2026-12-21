/** "Display Name <a@b.com>" -> "a@b.com"; a bare address passes through. Lowercased for comparison. */
export function extractEmailAddress(raw: string): string {
  const value = (raw || "").trim();
  const m = value.match(/<([^>]+)>\s*$/);
  return (m ? m[1] : value).trim().toLowerCase();
}

/** A bare address and nothing else. */
export const isAddress = (s: string): boolean => /^[^@\s,<>]+@[^@\s,<>]+$/.test(s);
