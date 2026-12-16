import type { BeforeWrite } from "@flock/app-kit";

/** A customer's GSTIN as kept: trimmed and in capitals ("29aabct5521m1zp " is kept as "29AABCT5521M1ZP"); an empty one as none. */
export const tidyGstin = (v: unknown): unknown => (typeof v === "string" ? v.trim().toUpperCase() || null : v);

/** The kit's `beforeWrite` for this app: every customer write through `/api/_data/customers` (the pages, the chat, an agent)
 *  keeps the GSTIN tidied, as the Add and Edit forms did before the pages were page files. */
export const tidyCustomerWrites: BeforeWrite = (table, write) =>
  table === "customers" && "gstin" in write ? { ...write, gstin: tidyGstin(write.gstin) } : write;
