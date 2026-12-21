// Is this the person themselves: a message of theirs (isOwnMessage), an address of theirs (isOwnAddress)? The one answer to
// that question, for the card, who a reply reaches, the draft gate, reply_context and the follow-ups. A message is theirs when
// it is a sent-folder row, when it is from one of their own addresses, or when Gmail itself labels its sender "me" (the address
// may then be an alias Flock does not list). An inbox read lists a thread by its newest message, so the person's own reply is
// journaled from there too, with no folder mark: the folder alone never answers this. Which addresses are theirs is
// own-addresses.ts's.
import { extractEmailAddress, isAddress } from "./email-address";

export const SENT_FOLDER = "sent";

type Raw = Record<string, unknown> | null | undefined;

/** The person's own addresses, bare and lower-cased. */
export type OwnAddresses = ReadonlySet<string>;

export const ownAddressSet = (list: Iterable<string | null | undefined>): OwnAddresses =>
  new Set([...list].map((a) => extractEmailAddress(a ?? "")).filter(Boolean));

export function isSentRow(e: { raw?: Raw }): boolean {
  return e?.raw?.folder === SENT_FOLDER;
}

/** The address of a listed row's "me" chip, as Gmail shows it; "" when the row has none. */
export function meChipAddress(raw: Raw): string {
  const chips = Array.isArray(raw?.chips) ? (raw.chips as Array<Record<string, unknown> | null>) : [];
  const labelled = (c: Record<string, unknown> | null) => [c?.name, c?.text].some((s) => String(s ?? "").trim().toLowerCase() === "me");
  const me = chips.find((c) => labelled(c) && isAddress(String(c?.email ?? "").trim()));
  return me ? String(me.email).trim() : "";
}

/** One address, bare or as "Name <address>". */
export const isOwnAddress = (address: unknown, own: OwnAddresses): boolean =>
  typeof address === "string" && own.has(extractEmailAddress(address));

/** `from`: the sender, as an address or "Name <address>". `raw`: the listed row, when the message came from the journal. */
export function isOwnMessage(m: { from?: unknown; raw?: Raw }, own: OwnAddresses): boolean {
  if (isSentRow(m)) return true;
  const from = typeof m.from === "string" ? extractEmailAddress(m.from) : "";
  return !!from && (isOwnAddress(from, own) || from === meChipAddress(m.raw).toLowerCase());
}
