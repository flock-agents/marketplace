// The closed lists and the app aliases the rest of revision 2 reads.
import { describe, it, expect } from "bun:test";
import { appName, appOf, APP_NAMES, CART_SYNC, cartSync, isKnownApp, SHOP_APPS } from "./db/constants";

describe("appOf", () => {
  it("reads an app however it is written, and is null for anything else", () => {
    for (const [said, id] of [["Zepto", "zepto"], ["zepto-mcp", "zepto"], ["Swiggy", "swiggy-instamart"], ["Instamart", "swiggy-instamart"], ["swiggy instamart", "swiggy-instamart"],
      ["swiggy-instamart-mcp", "swiggy-instamart"], ["Blinkit", "zomato-blinkit"], ["Zomato Blinkit", "zomato-blinkit"], ["big basket", "bigbasket"], [" BigBasket ", "bigbasket"],
      ["Amazon", "amazon"], ["amazon fresh", "amazon"], ["amazon-fresh", "amazon"]]) expect(appOf(said), said).toBe(id as any);
    for (const bad of ["", "  ", "!!", 7, null, undefined]) expect(appOf(bad), String(bad)).toBeNull();
  });

  it("keeps any other grocery app under a cleaned id, and refuses food-delivery names", () => {
    for (const [said, id] of [["6AM Basket", "6ambasket"], ["6ambasket", "6ambasket"], ["Example Greens", "examplegreens"], ["ExampleGreens", "examplegreens"], ["Example Pantry", "examplepantry"], ["examplemart", "examplemart"],
      ["Big Basket", "bigbasket"], ["Zepto", "zepto"], ["Blinkit", "zomato-blinkit"], ["instamart", "swiggy-instamart"], ["amazon fresh", "amazon"], ["Amazon", "amazon"], ["Swiggy", "swiggy-instamart"]])
      expect(appOf(said), said).toBe(id);
    for (const no of ["Zomato", "Domino's", "dominos", "EatSure", "Magicpin", "Uber Eats"]) expect(appOf(no), no).toBeNull();
    expect(appOf(appOf("Example Greens"))).toBe("examplegreens");
    for (const no of ["none", "None", "n/a", "NA", "nil", "no", "-"]) expect(appOf(no), no).toBeNull();
  });

  it("names and carts: a known app has its own name and cart rule, any other the family's words and a cart", () => {
    expect(isKnownApp("zepto")).toBe(true);
    expect(isKnownApp("examplegreens")).toBe(false);
    expect(appName("zepto", "ZEPTO")).toBe("Zepto");
    expect(appName("examplegreens", "ExampleGreens")).toBe("ExampleGreens");
    expect(appName("examplegreens")).toBe("examplegreens");
    expect(cartSync("amazon")).toBe(false);
    expect(cartSync("examplegreens")).toBe(true);
    expect(cartSync("zepto")).toBe(true);
  });

  it("every app has a name, and only Amazon has no cart to copy", () => {
    for (const a of SHOP_APPS) expect(APP_NAMES[a]).toBeString();
    expect(APP_NAMES.amazon).toBe("Amazon Fresh");
    expect(SHOP_APPS.filter((a) => !CART_SYNC[a])).toEqual(["amazon"]);
  });
});
