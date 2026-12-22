// Is this the person themselves: a message of theirs (isOwnMessage), an address of theirs (isOwnAddress)? The one answer to
// that question, for the card, who a reply reaches, the draft gate, reply_context and the follow-ups. An address is theirs when
// it is one of their own accounts as Flock lists them (own-addresses.ts), and never by a name: Gmail shows the person as "me",
// but anyone can call themselves that. So an alias Flock does not list counts as someone else. A message is theirs when it is
// from one of those addresses, or a sent-folder row. An inbox read lists a thread by its newest message, so the person's own
// reply is journaled from there too, with no folder mark: the folder alone never answers this.
import { extractEmailAddress } from "./email-address";

export const SENT_FOLDER = "sent";

type Raw = Record<string, unknown> | null | undefined;

/** The person's own addresses, bare and lower-cased. */
export type OwnAddresses = ReadonlySet<string>;

export const ownAddressSet = (list: Iterable<string | null | undefined>): OwnAddresses =>
  new Set([...list].map((a) => extractEmailAddress(a ?? "")).filter(Boolean));

export function isSentRow(e: { raw?: Raw }): boolean {
  return e?.raw?.folder === SENT_FOLDER;
}

/** One address, bare or as "Name <address>". */
export const isOwnAddress = (address: unknown, own: OwnAddresses): boolean =>
  typeof address === "string" && own.has(extractEmailAddress(address));

/** `from`: the sender, as an address or "Name <address>". `raw`: the listed row, when the message came from the journal. */
export const isOwnMessage = (m: { from?: unknown; raw?: Raw }, own: OwnAddresses): boolean => isSentRow(m) || isOwnAddress(m.from, own);
