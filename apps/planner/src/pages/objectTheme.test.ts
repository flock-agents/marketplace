import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { themeObject } from "./objectTheme";

const raw = (name: string) => readFileSync(new URL(`../objects/${name}.svg`, import.meta.url), "utf8");

describe("the planner's own objects, themed as the kit's ObjectIcon themes them", () => {
  it("ink outline becomes currentColor, each palette fill its --obj-* token, hidden from screen readers", () => {
    const flame = themeObject(raw("flame"));
    expect(flame.startsWith('<svg aria-hidden="true" focusable="false" ')).toBe(true);
    expect(flame).toContain('stroke="currentColor"');
    expect(flame).toContain('style="fill:var(--obj-coral)"');
    expect(flame).toContain('style="fill:var(--obj-yellow)"');
    expect(flame).not.toMatch(/fill="#/);
    expect(themeObject(raw("dumbbell"))).toContain("var(--obj-stone)");
    expect(themeObject(raw("hotel-bell"))).toContain("var(--obj-brown)");
  });
  it("each is drawn to STYLE.md: a 48 box, the 1.6 ink outline, nothing the kit's allowlist refuses", () => {
    for (const name of ["flame", "dumbbell", "hotel-bell"]) {
      const svg = raw(name);
      expect(svg).toContain('viewBox="0 0 48 48"');
      expect(svg).toContain('stroke="#1d1b16" stroke-width="1.6"');
      expect(svg).not.toMatch(/<(text|image|use|style|script|foreignObject)\b|style=|url\(|href|\bon\w+=/);
    }
  });
});
