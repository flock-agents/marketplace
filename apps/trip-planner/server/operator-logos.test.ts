import { describe, it, expect } from "bun:test";
import { mkdtempSync, existsSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { airlineCode, airlineLogoUrl, logoFor, logoKeyFor, operatorLogos } from "./operator-logos";

const PNG = (n: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n, n, n]);
const png = (bytes: Uint8Array, status = 200) => new Response(bytes as unknown as BodyInit, { status, headers: { "Content-Type": "image/png" } });

describe("task 18: an option's operator logo", () => {
  it("an airline's IATA code comes only from a service number (two characters with a letter, then digits)", () => {
    expect(airlineCode("KL 1401")).toBe("KL");
    expect(airlineCode("KL1401")).toBe("KL");
    expect(airlineCode("6E 6125")).toBe("6E");
    expect(airlineCode("FR-8341")).toBe("FR");
    expect(airlineCode("16381")).toBeNull();
    expect(airlineCode("12 345")).toBeNull();
    expect(airlineCode("KLM")).toBeNull();
    expect(airlineCode("")).toBeNull();
    expect(airlineCode(null)).toBeNull();
  });
  it("which logo to look up: a flight's airline code; else an operator the agent named or that carries a service number; never a generic phrase (fix round 1, M4)", () => {
    expect(logoKeyFor({ kind: "flight", trip: { number: "KL 1401" } }, { operator: "KLM", sure: true })).toBe("iata:KL");
    expect(logoKeyFor({ kind: "train", trip: { number: "ER9310" } }, { operator: "Eurostar", sure: true })).toBe("op:Eurostar");
    expect(logoKeyFor({ kind: "bus", trip: null }, { operator: "Night bus via Brussels", sure: false })).toBeNull();
    expect(logoFor({ kind: "train", trip: null }, { operator: "Eurostar", sure: true }, { get: (k) => (k === "op:Eurostar" ? "https://upload.wikimedia.org/e.png" : undefined), soon: async () => {} })).toBe("https://upload.wikimedia.org/e.png");
    expect(logoFor({ kind: "flight", trip: { number: "KL 1401" } }, { operator: "KLM", sure: true }, { get: () => "", soon: async () => {} })).toBeNull();
  });
  it("fix round 1 (I2): each airline code is checked once: a real PNG is its logo; pics.avs.io's placeholder, a 404 or a non-image is no logo; an error is tried again", async () => {
    const dir = mkdtempSync(join(tmpdir(), "trip-logos-"));
    const asked: string[] = [];
    let down = false;
    const fetcher = async (url: string | URL | Request) => {
      const u = String(url);
      asked.push(u.slice(u.lastIndexOf("/") + 1));
      if (down) throw new Error("network");
      if (u.endsWith("/KL.png")) return png(PNG(1));
      if (u.endsWith("/X7.png")) return png(PNG(0), 404);
      if (u.endsWith("/HT.png")) return new Response("<html>", { headers: { "Content-Type": "text/html" } });
      return png(PNG(9)); // the generic plane: what any unknown code (YY, ZQ) gets
    };
    const a = operatorLogos(join(dir, "logos.json"), fetcher as any);
    await a.soon(["iata:KL", "iata:ZQ", "iata:X7", "iata:HT"]);
    expect(a.get("iata:KL")).toBe(airlineLogoUrl("KL"));
    expect(a.get("iata:ZQ")).toBe("");
    expect(a.get("iata:X7")).toBe("");
    expect(a.get("iata:HT")).toBe("");
    // The placeholder is learned once from a code that cannot be an airline's.
    expect(asked.filter((x) => x === "YY.png")).toHaveLength(1);
    const before = asked.length;
    await a.soon(["iata:KL", "iata:ZQ"]);
    expect(asked.length).toBe(before);
    down = true;
    await a.soon(["iata:AF"]);
    expect(a.get("iata:AF")).toBeUndefined();
    // Kept on disk: a new instance asks nothing again.
    const b = operatorLogos(join(dir, "logos.json"), (async () => { throw new Error("should not fetch"); }) as any);
    await b.soon(["iata:KL", "iata:ZQ"]);
    expect(b.get("iata:KL")).toBe(airlineLogoUrl("KL"));
    expect(existsSync(join(dir, "logos.json"))).toBe(true);
  });
  it("operators are looked up once on Wikipedia (a picture or none); a failed lookup is tried again later", async () => {
    const dir = mkdtempSync(join(tmpdir(), "trip-logos-"));
    const file = join(dir, "logos.json");
    const asked: string[] = [];
    const wiki = (src: string | null, ok = true) => async (url: string | URL | Request) => {
      asked.push(decodeURIComponent(String(url)).match(/gsrsearch=([^&]+)/)![1]);
      if (!ok) return new Response("no", { status: 503 });
      const title = decodeURIComponent(String(url)).match(/gsrsearch=([^&]+)/)![1];
      return new Response(JSON.stringify({ query: { pages: [src ? { title, thumbnail: { source: src } } : { title }] } }), { headers: { "Content-Type": "application/json" } });
    };
    const a = operatorLogos(file, wiki("https://upload.wikimedia.org/e.png") as any);
    await a.soon(["op:Eurostar", "op:Eurostar"]);
    expect(a.get("op:Eurostar")).toBe("https://upload.wikimedia.org/e.png");
    expect(asked).toEqual(["Eurostar"]);
    const b = operatorLogos(file, wiki(null) as any);
    await b.soon(["op:Eurostar", "op:FlixBus"]);
    expect(b.get("op:FlixBus")).toBe("");
    expect(asked).toEqual(["Eurostar", "FlixBus"]);
    const c = operatorLogos(join(dir, "other.json"), wiki(null, false) as any);
    await c.soon(["op:RegioJet"]);
    expect(c.get("op:RegioJet")).toBeUndefined();
  });
});
