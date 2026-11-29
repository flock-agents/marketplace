import { describe, it, expect } from "bun:test";
import { mkdtempSync, existsSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { airlineCode, airlineLogoUrl, logoFor, operatorLogos } from "./operator-logos";

describe("task 18: an option's operator logo", () => {
  it("an airline's IATA code comes from its service number", () => {
    expect(airlineCode("KL 1401")).toBe("KL");
    expect(airlineCode("KL1401")).toBe("KL");
    expect(airlineCode("6E 6125")).toBe("6E");
    expect(airlineCode("FR-8341")).toBe("FR");
    expect(airlineCode("U2 4512")).toBe("U2");
    expect(airlineCode("16381")).toBeNull();
    expect(airlineCode("12 345")).toBeNull();
    expect(airlineCode("")).toBeNull();
    expect(airlineCode(null)).toBeNull();
  });
  it("a flight with a code gets the airline logo (PNG, through the app's photo proxy on the page); a train or bus its operator's looked-up picture", () => {
    const cache = { get: (n: string) => (n === "Eurostar" ? "https://upload.wikimedia.org/eurostar.png" : n === "FlixBus" ? "" : undefined), soon: async () => {} };
    expect(logoFor({ kind: "flight", trip: { number: "KL 1401" } }, "KLM", cache)).toBe(airlineLogoUrl("KL"));
    expect(airlineLogoUrl("KL")).toBe("https://pics.avs.io/200/200/KL.png");
    expect(logoFor({ kind: "train", trip: { number: "ER9310" } }, "Eurostar", cache)).toBe("https://upload.wikimedia.org/eurostar.png");
    expect(logoFor({ kind: "bus", trip: null }, "FlixBus", cache)).toBeNull();
    expect(logoFor({ kind: "train", trip: null }, "Unknown Rail", cache)).toBeNull();
    // A flight with no usable code falls back to its operator's picture.
    expect(logoFor({ kind: "flight", trip: { number: "1401" } }, "Eurostar", cache)).toBe("https://upload.wikimedia.org/eurostar.png");
    expect(logoFor({ kind: "flight", trip: null }, "", cache)).toBeNull();
  });
  it("operators are looked up once (cached on disk, a picture or none); a failed lookup is tried again later", async () => {
    const dir = mkdtempSync(join(tmpdir(), "trip-logos-"));
    const file = join(dir, "operators.json");
    const asked: string[] = [];
    const wiki = (src: string | null, ok = true) => async (url: string | URL | Request) => {
      asked.push(decodeURIComponent(String(url)).match(/gsrsearch=([^&]+)/)![1]);
      if (!ok) return new Response("no", { status: 503 });
      return new Response(JSON.stringify({ query: { pages: [src ? { thumbnail: { source: src } } : {}] } }), { headers: { "Content-Type": "application/json" } });
    };
    const a = operatorLogos(file, wiki("https://upload.wikimedia.org/e.png") as any);
    expect(a.get("Eurostar")).toBeUndefined();
    await a.soon(["Eurostar", "Eurostar"]);
    expect(a.get("Eurostar")).toBe("https://upload.wikimedia.org/e.png");
    expect(asked).toEqual(["Eurostar"]);
    expect(existsSync(file)).toBe(true);
    const b = operatorLogos(file, wiki(null) as any);
    await b.soon(["Eurostar", "FlixBus"]);
    expect(b.get("Eurostar")).toBe("https://upload.wikimedia.org/e.png");
    expect(b.get("FlixBus")).toBe("");
    expect(asked).toEqual(["Eurostar", "FlixBus"]);
    const c = operatorLogos(join(dir, "other.json"), wiki(null, false) as any);
    await c.soon(["RegioJet"]);
    expect(c.get("RegioJet")).toBeUndefined();
  });
});
