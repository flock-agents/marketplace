// Copied verbatim from flock-app/frontend/src/lib/bird/render.ts (Flock origin/stage, 16 Dec) so the Week page's tabs draw each
// person's passport bird as Flock does; only the spec import's path differs. Kept outside src/ because its art palette is
// Flock's bird colours, not theme colours (the kit's raw-colour check reads src/).
// A bird avatar as an SVG string: the passport birds of docs/superpowers/specs/bird-avatars/passport.html (its
// bird()), face filling a round frame. app/bird.css animates the face parts by data-state. Pure and deterministic:
// the same inputs give the same string. Every value written into the markup comes from passport.ts's tables (a spec
// outside them falls back to a sky songbird), a number, or an id suffix cut to letters, digits and dashes, so
// nothing a caller passes can add markup.
import { COLORS, HAT_RISE, INK, SPECIES_ART, cx, cy, faceAccSvg, hatSvg, mix, r } from "./passport";
import {
  BIRD_COLORS,
  BIRD_FACES,
  BIRD_HEADS,
  BIRD_SPECIES,
  type BirdColor,
  type BirdFace,
  type BirdHead,
  type BirdSpec,
  type BirdSpecies,
} from "../../src/flock/ui/bird/spec";

/** `awake` is shown as Idle. There is no error state: an agent that hit a problem shows `needs`. */
export type BirdState = "awake" | "working" | "needs" | "done" | "sleeping";

export interface BirdRenderOptions {
  theme: "light" | "dark";
  state: BirdState;
  /** Seconds before the first blink, so a row of birds does not blink together. Default 0. */
  blinkDelay?: number;
  /** Ends the clip id; default a hash of the inputs. Pass one when the same bird is on a page twice. */
  idSuffix?: string;
}

const STATES: readonly BirdState[] = ["awake", "working", "needs", "done", "sleeping"];
const SW = 1.5;
const TALL_HATS: readonly BirdHead[] = ["tophat", "cap", "beanie", "crown", "chef"];

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
export const BIRD_SPECIES_LABEL: Record<BirdSpecies, string> = {
  robin: "Songbird", owl: "Owl", penguin: "Penguin", flamingo: "Flamingo", duck: "Duck",
  toucan: "Toucan", hen: "Hen", crow: "Crow", eagle: "Eagle", parrot: "Parrot",
};
export const BIRD_COLOR_LABEL = Object.fromEntries(BIRD_COLORS.map((c) => [c, cap(c)])) as Record<BirdColor, string>;
export const BIRD_COLOR_SWATCH = Object.fromEntries(BIRD_COLORS.map((c) => [c, COLORS[c][0]])) as Record<BirdColor, string>;
export const BIRD_HEAD_LABEL: Record<BirdHead, string> = {
  none: "None", tophat: "Top hat", cap: "Cap", beanie: "Beanie", crown: "Crown",
  headphones: "Headphones", chef: "Chef's hat", flower: "Flower",
};
export const BIRD_FACE_LABEL: Record<BirdFace, string> = {
  none: "None", specs: "Round specs", shades: "Shades", monocle: "Monocle", halfmoons: "Reading glasses",
};

const one = <T extends string>(list: readonly T[], v: unknown, fallback: T): T => ((list as readonly unknown[]).includes(v) ? (v as T) : fallback);

/** FNV-1a of `s` in base 36: a short, stable id suffix. */
function hashId(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** How much a tall hat shrinks the bird (about its feet, 24,47): 0.84, or less if the hat's peak would still poke
 *  out of the top of the circle at the light theme's 0.94 (the larger of the two theme scales). */
export function tallHatFit(hat: keyof typeof HAT_RISE, headTop: number): number {
  const peak = headTop + 1.6 - 1.14 * HAT_RISE[hat];
  const highest = 24 - 23 / 0.94; // where the peak may sit before the theme scale so it lands at y >= 1
  return Math.min(0.84, Math.floor(((47 - highest) / (47 - peak)) * 1000) / 1000);
}

const luminance = (hex: string) => {
  const [R, G, B] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
};

export function renderBirdSvg(spec: BirdSpec, opts: BirdRenderOptions): string {
  const shape = one(BIRD_SPECIES, spec.shape, "robin");
  const color = one(BIRD_COLORS, spec.color, "sky");
  const hat = one(BIRD_HEADS, spec.head, "none");
  const face = one(BIRD_FACES, spec.face, "none");
  const st = one(STATES, opts.state, "awake");
  const dark = opts.theme === "dark";
  const blink = Number.isFinite(opts.blinkDelay) ? Math.round((opts.blinkDelay as number) * 100) / 100 : 0;
  const id = "bird-" + ((opts.idSuffix ?? "").replace(/[^A-Za-z0-9-]/g, "") || hashId([shape, color, hat, face, st, dark ? "dark" : "light"].join("|")));

  const S = SPECIES_ART[shape];
  const [body0, L] = COLORS[color];
  // The crow is drawn darker than its colour, except in Flock orange: that one must still read as Flock.
  const darken = color === "flock" ? Math.min(S.darken ?? 0, 0.12) : S.darken;
  const B = darken ? mix(body0, INK, darken) : body0;
  const HX = S.rx ?? r, HY = S.ry ?? r, HC = S.hcy ?? cy, top = HC - HY;
  const HF = S.headFill ? S.headFill(B, L) : B;
  const E = S.eye, ex = [cx - E.dx, cx + E.dx], ey = E.y, er = E.er;

  let disc = dark ? `<circle class="disc" cx="24" cy="24" r="24" fill="${mix(B, "#ffffff", 0.62)}"/>` : "";
  if (st === "done") disc += `<circle class="aura" cx="24" cy="24" r="24" fill="#cfeedd"/>`;
  const scale = dark ? 0.84 : 0.94;
  const tall = TALL_HATS.includes(hat);
  const hatFit = tall ? `translate(24 47) scale(${tallHatFit(hat as keyof typeof HAT_RISE, top)}) translate(-24 -47)` : "";

  const body = `<path d="M1 52C1 42 10 37.2 24 37.2S47 42 47 52Z" fill="${B}"/>` +
    (S.noBelly ? "" : `<path d="M13 52c0-6 5-9 11-9s11 3 11 9z" fill="${L}" stroke="none"/>`) +
    (S.bodyExtra ? S.bodyExtra(B, L) : "") + (S.behind ? S.behind(B) : "");
  const tuft = tall ? "" : S.tuft(B, top);
  const head = `<ellipse cx="${cx}" cy="${HC}" rx="${HX}" ry="${HY}" fill="${HF}"/>` +
    `<path d="M${cx + HX * 0.62} ${HC - HY * 0.72}a${HX} ${HY} 0 0 1 ${HX * 0.2} ${HY * 1.46}a${HX * 1.2} ${HY * 1.2} 0 0 0 -${HX * 0.16} -${HY * 1.38}z" fill="${mix(HF, INK, 0.22)}" stroke="none" opacity=".35"/>` +
    S.patch(B, L);
  const cheeks = S.noCheeks ? `<g class="ck"></g>` :
    `<g class="ck" stroke="none" fill="#f08a8a" opacity=".45"><ellipse cx="${ex[0] - er - 0.2}" cy="${ey + er + 2.6}" rx="2.3" ry="1.3"/><ellipse cx="${ex[1] + er + 0.2}" cy="${ey + er + 2.6}" rx="2.3" ry="1.3"/></g>`;
  const pr = er * (E.pr ?? 0.52);
  const eyes = ex.map((x) => `<g class="eye"><circle cx="${x}" cy="${ey}" r="${er}" fill="${E.iris ?? "#fffdf8"}"/><g class="pup"><circle cx="${x}" cy="${ey}" r="${pr}" fill="${INK}" stroke="none"/><circle cx="${x - pr * 0.35}" cy="${ey - pr * 0.4}" r="${pr * 0.36}" fill="#fff" stroke="none"/></g></g>`).join("");
  const w = er + 0.2;
  const happy = `<g class="eh" fill="none" stroke-width="${SW * 1.2}">${ex.map((x) => `<path d="M${x - w} ${ey + 1}q${w} ${-w * 1.6} ${2 * w} 0"/>`).join("")}</g>`;
  const shut = `<g class="es" fill="none" stroke-width="${SW * 1.15}">${ex.map((x) => `<path d="M${x - w} ${ey - 0.2}q${w} ${w * 1.05} ${2 * w} 0"/>`).join("")}</g>`;
  const squeeze = `<g class="esq" fill="none" stroke-width="${SW * 1.25}">${ex.map((x, i) => { const d = i === 0 ? 1 : -1; return `<path d="M${x - d * w} ${ey - w * 0.75}L${x + d * w * 0.7} ${ey}L${x - d * w} ${ey + w * 0.75}"/>`; }).join("")}</g>`;
  const bt = ey - er - 1.9, bw = er + 0.7;
  const brow = (x: number, i: number) => {
    const inn = i === 0 ? x + bw : x - bw, out = i === 0 ? x - bw : x + bw;
    switch (st) {
      case "working": return `M${out} ${bt - 1}L${inn} ${bt + 0.9}`;
      case "needs": return `M${out} ${bt + 0.2}Q${x} ${bt - 2.4} ${inn} ${bt + 0.2}`;
      case "done": return `M${out} ${bt}Q${x} ${bt - 1.9} ${inn} ${bt}`;
      case "sleeping": return `M${out} ${bt + 0.9}Q${x} ${bt + 0.1} ${inn} ${bt + 0.9}`;
      default: return `M${out} ${bt}Q${x} ${bt - 1.4} ${inn} ${bt}`;
    }
  };
  const brows = `<path class="brows" d="${ex.map(brow).join("")}" fill="none" stroke="${luminance(HF) < 0.28 ? "#fbf7ee" : INK}" stroke-width="${SW * (S.browW ?? 1.2)}"/>`;
  const bk = S.beak(ey + er + 2.4);
  const mouth = `<path class="mouth" d="M${cx - bk.mw} ${bk.my}Q${cx} ${bk.my + bk.mh * 1.6} ${cx + bk.mw} ${bk.my}Z" fill="${bk.mfill ?? "#d8604a"}"/>`;
  const feather = (x: number, y: number, a: number, sc = 1) =>
    `<path transform="translate(${x} ${y}) rotate(${a}) scale(${sc})" d="M0 -3.2C1.6 -1.6 1.6 1.4 0 3.2-1.6 1.4-1.6-1.6 0-3.2zM0 -2.4V2.6" fill="${B}" stroke-width="1"/>`;
  const fly = `<g class="fly" style="--fx:-5px;--fy:-6px;--fr:-50deg">${feather(cx - r * 0.62, cy - r * 0.72, -35)}</g>` +
    `<g class="fly" style="--fx:6px;--fy:-4px;--fr:60deg">${feather(cx + r * 0.75, cy - r * 0.55, 40, 0.85)}</g>`;
  const zz = st === "sleeping"
    ? `<g class="zzz" ${dark ? `fill="#e8e4dc" stroke="${INK}" stroke-width="1.6" stroke-linejoin="round" paint-order="stroke"` : `fill="${INK}" stroke="none"`} font-weight="800" font-family="system-ui, sans-serif"><text class="zz" x="33.5" y="13" font-size="11">z</text><text class="zz zz2" x="40" y="6.5" font-size="9">z</text></g>`
    : "";

  return (
    `<svg class="bird" viewBox="0 0 48 48" data-state="${st}" style="--blink:${blink}s" aria-hidden="true">` +
    `<defs><clipPath id="${id}"><circle cx="24" cy="24" r="24"/></clipPath></defs>${disc}` +
    `<g clip-path="url(#${id})"><g transform="translate(24 24) scale(${scale}) translate(-24 -24)"><g transform="${hatFit}">` +
    `<g stroke="${INK}" stroke-width="${SW}" stroke-linejoin="round" stroke-linecap="round">` +
    `${body}${fly}<g class="headg"><g class="tuft">${tuft}</g>${head}<g class="face">${cheeks}${eyes}${squeeze}${happy}${shut}${brows}${mouth}${bk.top}${faceAccSvg(face, ex, ey, er)}</g><g class="hat">${hatSvg(hat, top)}</g></g>` +
    `</g></g></g></g>${zz}</svg>`
  );
}
