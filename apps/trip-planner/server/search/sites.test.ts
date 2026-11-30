import { describe, it, expect } from "bun:test";
import { knownSite, normaliseSite, siteName, siteNames, KNOWN_SITES } from "./sites";
import { sellerSite, siteOfUrl } from "./sdk-adapter";
import { siteFacts } from "./gather";

describe("known booking sites", () => {
  it("lists the sites the app knows, each with a link", () => {
    expect(KNOWN_SITES.map((s) => s.id)).toEqual(["smartbuy", "makemytrip", "booking", "airbnb", "agoda", "cleartrip", "goibibo", "irctc", "confirmtkt"]);
    for (const s of KNOWN_SITES) expect(s.url).toStartWith("https://");
    expect(knownSite("smartbuy")).toMatchObject({ name: "HDFC SmartBuy", url: "https://offers.smartbuy.hdfcbank.com", kinds: ["stay", "travel"] });
    expect(knownSite("confirmtkt")!.note).toContain("read-only");
    expect(knownSite("irctc")!.note).toContain("sign-in");
  });
  it("finds a site by any of its names or links", () => {
    for (const n of ["smartbuy", "SmartBuy", "hdfc smartbuy", "HDFC Smart Buy", "https://offers.smartbuy.hdfcbank.com/hotels?city=varkala"]) expect(normaliseSite(n)).toBe("smartbuy");
    expect(normaliseSite("Booking.com")).toBe("booking");
    expect(normaliseSite("www.booking.com")).toBe("booking");
    expect(normaliseSite("Make My Trip")).toBe("makemytrip");
    expect(normaliseSite("https://www.irctc.co.in/nget/train-search")).toBe("irctc");
    expect(normaliseSite("Confirm Tkt")).toBe("confirmtkt");
    expect(normaliseSite("  Kerala Homestays ")).toBe("Kerala Homestays");
    expect(knownSite("Kerala Homestays")).toBeNull();
  });
  it("names them as the person reads them", () => {
    expect(siteName("smartbuy")).toBe("HDFC SmartBuy");
    expect(siteName("booking.com")).toBe("Booking");
    expect(siteName("google")).toBe("Google");
    expect(siteName("teavalley")).toBe("Teavalley");
    expect(siteNames(["smartbuy", "HDFC SmartBuy", "irctc"])).toEqual(["HDFC SmartBuy", "IRCTC"]);
  });
  it("a seller or link on a known site files under its id", () => {
    expect(sellerSite("HDFC SmartBuy")).toBe("smartbuy");
    expect(sellerSite("Booking.com")).toBe("booking");
    expect(sellerSite("Expedia")).toBe("expedia");
    expect(siteOfUrl("https://offers.smartbuy.hdfcbank.com/x")).toBe("smartbuy");
    expect(siteOfUrl("https://www.airbnb.co.in/rooms/1")).toBe("airbnb");
    expect(siteOfUrl("https://www.teavalley.example/x")).toBe("teavalley");
  });
  it("a site job is told a known site's name, link and note; an unknown site only its name", () => {
    expect(siteFacts("smartbuy")).toEqual({ site_name: "HDFC SmartBuy", site_url: "https://offers.smartbuy.hdfcbank.com", site_note: knownSite("smartbuy")!.note });
    expect(siteFacts("booking")).toEqual({ site_name: "Booking", site_url: "https://www.booking.com" });
    expect(siteFacts("Kerala Homestays")).toEqual({});
  });
});
