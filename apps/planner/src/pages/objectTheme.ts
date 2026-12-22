// An object's raw SVG themed as the kit's objects-index themeSvg does it: the ink outline becomes currentColor, each palette fill
// its --obj-* token, and the picture is hidden from screen readers. Only for the planner's own three objects (src/objects/),
// which are written to STYLE.md: no style=, no url(), six-digit hex.

/** STYLE.md's palette: hex to its --obj-* name (the kit's PALETTE). */
export const OBJECT_PALETTE: Record<string, string> = {
  "#1d1b16": "ink", "#fffdf8": "paper", "#f5c95c": "yellow", "#f2994a": "orange", "#e8603f": "coral", "#9cc3e6": "blue", "#9cc5a1": "green",
  "#cfe6d2": "green-soft", "#d9b38c": "tan", "#c9a27a": "brown", "#e6dfd2": "stone", "#f3b8a6": "pink", "#2a2925": "dark", "#ffffff": "white",
};

export function themeObject(raw: string): string {
  return raw.trim()
    .replace(/(stroke|fill)="#1d1b16"/gi, '$1="currentColor"')
    .replace(/fill="(#[0-9a-f]{6})"/gi, (all, hex: string) => (OBJECT_PALETTE[hex.toLowerCase()] ? `style="fill:var(--obj-${OBJECT_PALETTE[hex.toLowerCase()]})"` : all))
    .replace(/^<svg /, '<svg aria-hidden="true" focusable="false" ');
}
