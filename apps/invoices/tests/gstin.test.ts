import { describe, expect, it } from "bun:test";
import { tidyCustomerWrites, tidyGstin } from "../server/gstin";

const ctx = { op: "insert" as const, stored: null, template: null, by: "user:maya" };

describe("a customer's GSTIN is kept tidy", () => {
  it("is trimmed and in capitals; an empty one is none", () => {
    expect(tidyGstin(" 29aabct5521m1zp ")).toBe("29AABCT5521M1ZP");
    expect(tidyGstin("  ")).toBeNull();
    expect(tidyGstin(null)).toBeNull();
  });
  it("on every customer write that names it, and nowhere else", async () => {
    expect(await tidyCustomerWrites("customers", { name: "Acme", gstin: "29aabct5521m1zp" }, ctx)).toEqual({ name: "Acme", gstin: "29AABCT5521M1ZP" });
    expect(await tidyCustomerWrites("customers", { name: "Acme" }, ctx)).toEqual({ name: "Acme" });
    expect(await tidyCustomerWrites("invoices", { gstin: "x" }, ctx)).toEqual({ gstin: "x" });
  });
});
