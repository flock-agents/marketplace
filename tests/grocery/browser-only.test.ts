// The website shops (bigbasket, zomato-blinkit) have no scripts: the agent does every job in the browser, so a site
// that changed is seen and worked around instead of failing silently. Run: bun test ./tests/grocery.
import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "fs";
import { join } from "path";

const skills = join(import.meta.dir, "../../skills");
const SHOPS = [
  { slug: "bigbasket", session: "bigbasket", orders: "https://www.bigbasket.com/member/active-orders/" },
  { slug: "zomato-blinkit", session: "blinkit", orders: "https://blinkit.com/account/orders" },
];

for (const { slug, session, orders } of SHOPS) {
  describe(slug, () => {
    const manifest = JSON.parse(readFileSync(join(skills, slug, "flock.skill.json"), "utf8"));
    const doc = readFileSync(join(skills, slug, "instructions.md"), "utf8");

    it("ships no script and names no function", () => {
      expect(existsSync(join(skills, slug, "scripts"))).toBe(false);
      expect(manifest.hasScripts).toBe(false);
      expect(manifest.security.allowedFunctions).toEqual([]);
      for (const gone of ["view-order-history", "search-products", "add-to-cart", "view-cart", "set-delivery-location", "empty-cart"]) expect(doc).not.toContain(gone);
    });

    it("keeps its sign-in, and works on that session", () => {
      expect(manifest.auth.browser.sessionName).toBe(session);
      expect(manifest.requires[0].type).toBe("browser_session");
      expect(doc).toContain(`\`open\` with \`session\` \`${session}\``);
    });

    it("says where past orders are, and what to do when a page has moved", () => {
      expect(doc).toContain(orders);
      expect(doc).toContain("When a page is missing or looks different");
      expect(doc).toContain('Never report "nothing found" from a missing page');
    });

    it("records an expired sign-in, and names the account when there are several", () => {
      expect(doc).toContain("/mark-outdated");
      expect(doc).toContain("When you hold more than one account for this shop, pass `account` too");
    });

    it("never pays without the one yes", () => {
      expect(doc).toContain("Paying always needs that one yes");
    });
  });
}
