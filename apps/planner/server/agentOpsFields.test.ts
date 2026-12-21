import { describe, expect, test } from "bun:test";
import { checkFields } from "./agentOps";

describe("an operation's fields", () => {
  test("tell takes the setup chat Flock adds, alone or with the Butler's lines", () => {
    expect(checkFields("tell", { chat: [{ id: "a1", who: "Ravi", text: "roti sabzi" }] })).toBeNull();
    expect(checkFields("tell", { chat: [{ id: "a1", who: "Ravi", text: "roti sabzi" }], lines: [{ text: "roti sabzi" }], butler: "Asha" })).toBeNull();
    expect(checkFields("tell", { lines: [{ text: "no dal at lunch" }] })).toBeNull();
  });

  test("a guessed field is still refused, with the fields the agent may send", () => {
    const r = checkFields("tell", { words: "no dal" });
    expect(r?.error).toContain("tell does not take words");
    expect(r?.error).toContain("Its fields: lines, butler, who, meals, what, kind, target, remove, keep_dishes.");
  });

  test("joiner_apps takes apps and connect_offered only; status still takes person only", () => {
    expect(checkFields("joiner_apps", { apps: ["Zepto"], connect_offered: true })).toBeNull();
    expect(checkFields("joiner_apps", { apps: [], person: "Priya" })?.error).toContain("Its fields: apps, connect_offered.");
    expect(checkFields("status", { person: "Priya", role: "joiner" })?.error).toContain("Its fields: person.");
  });
});

describe("the shop read operations", () => {
  test("read_orders takes app and account only; orders_page needs its read, page and orders; shop_connected needs how", () => {
    expect(checkFields("read_orders", { app: "examplemart", pages: 3 })?.error).toContain("read_orders does not take pages");
    expect(checkFields("read_orders", { app: "examplemart", account: "acct-a" })).toBeNull();
    expect(checkFields("orders_page", { read: "r1", orders: [] })?.error).toContain("orders_page needs page");
    expect(checkFields("shop_connected", { app: "examplemart", routine: "r1" })?.error).toContain("needs how");
    expect(checkFields("read_status", {})).toBeNull();
  });
});
