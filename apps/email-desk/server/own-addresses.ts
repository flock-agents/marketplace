import type { PlatformContext } from "@flock/app-sdk";
import { getStore } from "./store";
import { meChipAddress, ownAddressSet, type OwnAddresses } from "./lib/own-message";

type Accounts = { connectors: Pick<PlatformContext["connectors"], "accounts"> };

/** The copy's own addresses: every Gmail account it holds. Empty when Flock cannot say. */
export async function ownAddresses(platform: Accounts): Promise<OwnAddresses> {
  try {
    const r = await platform.connectors.accounts?.("gmail");
    if (r?.ok) return ownAddressSet((r.data?.accounts ?? []).map((a) => a.email));
  } catch { /* none known */ }
  return ownAddressSet([]);
}

/** `own`, and any address Gmail marks "me" on the thread's listed rows: an alias Flock does not list. A read of the thread
 *  carries no such mark, so its messages are told by it. Empty stays empty: with no account known, nothing can be said. */
export function withThreadAliases(own: OwnAddresses, accountId: string, threadId: string): OwnAddresses {
  if (own.size === 0) return own;
  const rows = getStore().query("SELECT raw FROM ingest_events WHERE account_id = ? AND thread_key = ? AND raw IS NOT NULL")
    .all(accountId, threadId) as Array<{ raw: string }>;
  return ownAddressSet([...own, ...rows.map((r) => meChipAddress(parsed(r.raw)))]);
}

/** The person's own addresses on one thread. */
export const ownAddressesOn = async (platform: Accounts, accountId: string, threadId: string): Promise<OwnAddresses> =>
  withThreadAliases(await ownAddresses(platform), accountId, threadId);

const parsed = (raw: string): Record<string, unknown> | null => { try { return JSON.parse(raw); } catch { return null; } };
