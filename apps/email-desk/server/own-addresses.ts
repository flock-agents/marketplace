import type { PlatformContext } from "@flock/app-sdk";
import { ownAddressSet, type OwnAddresses } from "./lib/own-message";

type Accounts = { connectors: Pick<PlatformContext["connectors"], "accounts"> };

/** The copy's own addresses: every Gmail account it holds. Empty when Flock cannot say. */
export async function ownAddresses(platform: Accounts): Promise<OwnAddresses> {
  try {
    const r = await platform.connectors.accounts?.("gmail");
    if (r?.ok) return ownAddressSet((r.data?.accounts ?? []).map((a) => a.email));
  } catch { /* none known */ }
  return ownAddressSet([]);
}
