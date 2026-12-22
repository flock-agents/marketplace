// Copied verbatim from flock-app/frontend/src/lib/bird/passport.ts (Flock origin/stage, 16 Dec) so the Week page's tabs draw each
// person's passport bird as Flock does; only the spec import's path differs. Kept outside src/ because its art palette is
// Flock's bird colours, not theme colours (the kit's raw-colour check reads src/).
// The passport birds' drawings, ported unchanged from docs/superpowers/specs/bird-avatars/passport.html
// (the owner-approved page, 2026-11-03). render.ts puts them together; app/bird.css animates the parts.
// Everything here is a constant or a number: nothing a caller passes is written into the markup.
/* eslint-disable */
import type { BirdColor, BirdFace, BirdHead, BirdSpecies } from "../../src/flock/ui/bird/spec";

export const INK = "#2a241f";

export function mix(a: string, b: string, t: number): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const x = p(a), y = p(b);
  return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join("");
}

/** Body, belly. */
export const COLORS: Record<BirdColor, [string, string]> = {
  sky: ["#9fc4e4", "#fbf7ee"], tomato: ["#e2775a", "#fbeedd"], sunflower: ["#f0c04a", "#fbf7ee"], mint: ["#93cfae", "#fbf7ee"],
  lilac: ["#c3b1e4", "#fbf7ee"], cocoa: ["#a8714f", "#f3e2cc"], rose: ["#eea0b8", "#fbf3ee"], moss: ["#a3b56a", "#f6f1dc"],
  slate: ["#8e98a8", "#eef0f2"], night: ["#3d4250", "#ece6da"],
  flock: ["#f06040", "#fdeee6"],
};

export interface Beak { top: string; my: number; mw: number; mh: number; mfill?: string }
export interface SpeciesArt {
  label: string;
  /** Head ellipse; a circle of radius r at cy when absent. */
  rx?: number; ry?: number; hcy?: number;
  eye: { dx: number; y: number; er: number; iris?: string; pr?: number };
  browW?: number; noCheeks?: boolean; noBelly?: boolean;
  /** Mix the body colour this far toward ink. */
  darken?: number;
  headFill?: (B: string, L: string) => string;
  behind?: (B: string) => string;
  bodyExtra?: (B: string, L: string) => string;
  tuft: (B: string, top: number) => string;
  patch: (B: string, L: string) => string;
  beak: (y: number) => Beak;
}

export const cx = 24, cy = 24.5, r = 17.2;
const TOP = cy - r;
// Species: eyes, tuft, face patch, beak. Every species uses the same expression parts.
export const SPECIES_ART: Record<BirdSpecies, SpeciesArt> = {
 robin:{label:'Robin',eye:{dx:6.8,y:23.4,er:4},
   tuft:(B,t)=>`<path d="M${cx-1.8} ${t+.6}q-.9-3.6 1.6-5.2-.1 2.4 1.1 3.6.7-2.4 3.4-2.9-1.6 2-1.6 4.4" fill="${B}"/>`,
   patch:(B,L)=>`<ellipse cx="${cx}" cy="${cy+r*.52}" rx="${r*.56}" ry="${r*.36}" fill="${L}" stroke="none"/>`,
   beak:y=>({top:`<path d="M${cx-3.2} ${y-.3}c2.2-1.4 4.3-1.4 6.5 0l-3.25 2.9z" fill="#e9a23b"/>`, my:y+.2, mw:3.1, mh:5.4})},
 eagle:{label:'Eagle',eye:{dx:6.4,y:22.6,er:3.6,iris:'#f2d36b',pr:.52},browW:2.5,noCheeks:true,noBelly:true,
   headFill:()=>'#fbf7ee',
   behind:()=>{let d='';const n=13;for(let i=0;i<=n;i++){const a=(122+i*(116/n))*Math.PI/180, rr=i%2? r+2.8 : r-1.2;d+=(i?'L':'M')+(cx+rr*Math.sin(a)).toFixed(2)+' '+(cy-rr*Math.cos(a)).toFixed(2);}return `<path d="${d}Z" fill="#fbf7ee"/>`;},
   tuft:(B,t)=>`<path d="M${cx-4} ${t+1.2}l1.2-3 1.6 2 1.2-3.2 1.4 3 1.8-2 .6 3.4" fill="#fbf7ee"/>`,
   patch:()=>'',
   beak:y=>({top:`<path d="M${cx-4} ${y-1.6}C${cx-4} ${y-4.6} ${cx+4} ${y-4.6} ${cx+4} ${y-1.6}C${cx+4} ${y+1.8} ${cx+2} ${y+3.8} ${cx+.4} ${y+6}C${cx-.2} ${y+4.4} ${cx-1.4} ${y+3.4} ${cx-2.4} ${y+2.6}C${cx-3.6} ${y+1.6} ${cx-4} ${y+.2} ${cx-4} ${y-1.6}z" fill="#f2c94c"/><path d="M${cx-2.6} ${y-1.8}q.6-1.3 1.8-1.4" fill="none" stroke="#fff" stroke-width=".8" opacity=".8"/>`, my:y+3, mw:3.4, mh:5})},
 parrot:{label:'Parrot',eye:{dx:6.9,y:22.4,er:3.5},noCheeks:true,
   tuft:(B,t)=>`<path d="M${cx-2.4} ${t+1.4}C${cx-6} ${t-3} ${cx-4.4} ${t-8} ${cx-1} ${t-9.2}C${cx-2.4} ${t-5.4} ${cx-1} ${t-2.4} ${cx+.6} ${t-.8}C${cx+.2} ${t-5.6} ${cx+3} ${t-9} ${cx+6.6} ${t-8.6}C${cx+3.6} ${t-6} ${cx+3} ${t-2.6} ${cx+3.6} ${t+1.6}z" fill="${B}"/><path d="M${cx-1} ${t-9.2}q-1.6 1.6-1.4 3.4M${cx+6.6} ${t-8.6}q-2.4.6-3.2 2.4" fill="none" stroke="#f0c04a" stroke-width="1.6"/>`,
   patch:(B,L)=>[-1,1].map(s=>`<ellipse cx="${cx+s*6.9}" cy="22.8" rx="5.8" ry="5.2" fill="#fbf7ee" stroke="none"/><path d="M${cx+s*3} 26.4q${s*3.6} 1 ${s*7.4}-.6M${cx+s*3.6} 18.4q${s*3.4} -1 ${s*6.8} .6" fill="none" stroke-width=".6" opacity=".35"/>`).join(''),
   bodyExtra:()=>[-1,1].map(s=>`<path d="M${24+s*23} 52C${24+s*23} 46 ${24+s*21} 42 ${24+s*17} 39.6L${24+s*12} 52Z" fill="#4f6bd8"/><path d="M${24+s*17} 39.6C${24+s*15.4} 39 ${24+s*14} 38.6 ${24+s*12.6} 38.4L${24+s*9} 52H${24+s*12}Z" fill="#f0c04a"/>`).join(''),
   beak:y=>({top:`<path d="M${cx-4.4} ${y-1.8}C${cx-4.4} ${y-5.6} ${cx+4.4} ${y-5.6} ${cx+4.4} ${y-1.8}C${cx+4.4} ${y+1.8} ${cx+2} ${y+4.8} ${cx} ${y+6.6}C${cx-2} ${y+4.8} ${cx-4.4} ${y+1.8} ${cx-4.4} ${y-1.8}z" fill="#efe6d4"/><path d="M${cx-2.4} ${y-2.8}q.8-1.2 2-1.2" fill="none" stroke-width=".8" opacity=".5"/>`, my:y+3.4, mw:4, mh:5.6, mfill:'#3a3532'})},
 penguin:{label:'Penguin',eye:{dx:6.6,y:23.6,er:3.8},
   tuft:()=>'',
   patch:(B,L)=>`<path d="M24 19.6C26.2 13.4 35.2 12.4 37.4 18.8 39.4 25.8 34.2 35.6 24 39.6 13.8 35.6 8.6 25.8 10.6 18.8 12.8 12.4 21.8 13.4 24 19.6z" fill="#fbf7ee" stroke="none"/>`,
   beak:y=>({top:`<path d="M${cx-2.6} ${y-.6}h5.2l-2.6 3.2z" fill="#2f2a26"/><path d="M${cx-2} ${y-.2}h4" fill="none" stroke="#e98a3b" stroke-width=".9"/>`, my:y+.4, mw:2.4, mh:4.4})},
 owl:{label:'Owl',rx:18.6,ry:16.2,hcy:25.6,eye:{dx:7,y:23.6,er:5,iris:'#f2c25a',pr:.56},noCheeks:true,
   tuft:()=>'',
   patch:(B,L)=>`<path d="M24 17.2C26.6 12.2 36 11.6 39 18 41.6 24 36.6 32.8 24 38.6 11.4 32.8 6.4 24 9 18 12 11.6 21.4 12.2 24 17.2z" fill="${mix(B,'#ffffff',.74)}" stroke="${mix(B,INK,.25)}" stroke-width="1.3"/>`,
   bodyExtra:(B)=>`<path d="M14.6 44.6l2 1.4 2-1.4M22 47l2 1.4 2-1.4M29.4 44.6l2 1.4 2-1.4M18.4 49.4l2 1.4 2-1.4M25.6 49.4l2 1.4 2-1.4" fill="none" stroke="${mix(B,INK,.35)}" stroke-width="1.1"/>`,
   beak:y=>({top:`<path d="M${cx-2.2} ${y-5.6}q2.2-1.6 4.4 0l-2.2 4.8z" fill="#e9a23b"/>`, my:y-1.4, mw:2.4, mh:4})},
 crow:{label:'Crow',rx:16.2,ry:17.8,hcy:24,darken:.42,eye:{dx:6.2,y:21.6,er:3.4},noCheeks:true,
   tuft:(B,t)=>`<path d="M${cx-1.6} ${t+1.4}C${cx-1.4} ${t-2.6} ${cx+2.4} ${t-4.8} ${cx+6.4} ${t-4.4}C${cx+3.6} ${t-3} ${cx+2.6} ${t-1} ${cx+2.8} ${t+1.6}z" fill="${B}"/>`,
   patch:()=>'',
   beak:y=>({top:`<path d="M${cx-3.4} ${y-3.2}Q${cx} ${y-5.2} ${cx+3.4} ${y-3.2}L${cx} ${y+9}z" fill="#3a3532"/><path d="M${cx-1.4} ${y-2.6}l1 5" fill="none" stroke="#fff" stroke-width=".7" opacity=".5"/>`, my:y+1.6, mw:3.8, mh:4.8})},
 flamingo:{label:'Flamingo',rx:16.4,ry:17.4,hcy:24.4,eye:{dx:6.4,y:21.4,er:3.4},
   tuft:(B,t)=>`<path d="M${cx-.6} ${t+1}C${cx-1.6} ${t-3} ${cx+1.4} ${t-6} ${cx+4.6} ${t-5.4}C${cx+2.4} ${t-4.4} ${cx+1.4} ${t-2.2} ${cx+2.2} ${t+1}z" fill="${B}"/><path d="M${cx+4.6} ${t-5.4}q-1.6.2-2.6 1.4" fill="none" stroke="${mix(B,INK,.3)}" stroke-width="1"/>`,
   patch:(B,L)=>`<ellipse cx="${cx}" cy="${cy+r*.56}" rx="${r*.44}" ry="${r*.3}" fill="${L}" stroke="none"/>`,
   beak:y=>({top:`<path d="M${cx-3.6} ${y-3}Q${cx} ${y-5} ${cx+3.6} ${y-3}L${cx+2.6} ${y+2.2}Q${cx+2.4} ${y+5.6} ${cx} ${y+7.4}Q${cx-2.4} ${y+5.6} ${cx-2.6} ${y+2.2}z" fill="#f6e6dc"/><path d="M${cx-2.6} ${y+2.4}Q${cx} ${y+1.4} ${cx+2.6} ${y+2.4}Q${cx+2.4} ${y+5.6} ${cx} ${y+7.4}Q${cx-2.4} ${y+5.6} ${cx-2.6} ${y+2.4}z" fill="#2f2a26"/>`, my:y+1.4, mw:3.4, mh:4.6})},
 toucan:{label:'Toucan',eye:{dx:7.2,y:20.8,er:3.2},noCheeks:true,
   tuft:()=>'',
   patch:(B,L)=>`<path d="M${cx-9.4} ${cy+r*.98}C${cx-11} ${cy+3} ${cx-6} ${cy-1} ${cx} ${cy-1}S${cx+11} ${cy+3} ${cx+9.4} ${cy+r*.98}z" fill="#fbe7a6" stroke="none"/>`+[-1,1].map(s=>`<circle cx="${cx+s*7.2}" cy="20.8" r="5" fill="#8fc0e4" stroke="none"/>`).join(''),
   beak:y=>({top:`<path d="M${cx-5.4} ${y-4.6}C${cx-5.4} ${y-7.4} ${cx+5.4} ${y-7.4} ${cx+5.4} ${y-4.6}C${cx+5.4} ${y+3} ${cx+2.6} ${y+8.4} ${cx} ${y+10.6}C${cx-2.6} ${y+8.4} ${cx-5.4} ${y+3} ${cx-5.4} ${y-4.6}z" fill="#f2a23b"/><path d="M${cx-5.3} ${y-3}C${cx-5} ${y-6.2} ${cx+5} ${y-6.2} ${cx+5.3} ${y-3}C${cx+2} ${y-4.6} ${cx-2} ${y-4.6} ${cx-5.3} ${y-3}z" fill="#f0d34a" stroke="none"/><path d="M${cx-1.9} ${y+7.6}C${cx-.6} ${y+7} ${cx+.6} ${y+7} ${cx+1.9} ${y+7.6}C${cx+1.2} ${y+9} ${cx+.6} ${y+9.8} ${cx} ${y+10.6}C${cx-.6} ${y+9.8} ${cx-1.2} ${y+9} ${cx-1.9} ${y+7.6}z" fill="#d9573d"/>`, my:y-1, mw:5.6, mh:5, mfill:'#d8604a'})},
 hen:{label:'Hen',eye:{dx:6.8,y:23,er:3.8},
   tuft:(B,t)=>`<path d="M${cx-6.4} ${t+3}C${cx-8.4} ${t-1} ${cx-5.4} ${t-3.6} ${cx-3} ${t-1.6}C${cx-3.4} ${t-5.4} ${cx+.8} ${t-6.6} ${cx+1.6} ${t-2.6}C${cx+3} ${t-5.6} ${cx+7.6} ${t-4.4} ${cx+6} ${t-.4}C${cx+8.6} ${t-.2} ${cx+8.6} ${t+3} ${cx+6.4} ${t+3.4}z" fill="#d9573d"/>`,
   patch:(B,L)=>`<ellipse cx="${cx}" cy="${cy+r*.6}" rx="${r*.5}" ry="${r*.32}" fill="${L}" stroke="none"/>`,
   beak:y=>({top:`<path d="M${cx-1.8} ${y+1.6}c-1.6 2.2-.6 4.6 1 4.8.9-.6 1-2.4.8-4.2M${cx+1.8} ${y+1.6}c1.6 2.2.6 4.6-1 4.8-.9-.6-1-2.4-.8-4.2" fill="#d9573d"/><path d="M${cx-2.8} ${y-.4}c1.9-1.3 3.7-1.3 5.6 0l-2.8 3z" fill="#f0c04a"/>`, my:y+.4, mw:2.6, mh:4})},
 duck:{label:'Duck',eye:{dx:6.8,y:21.8,er:3.8},
   tuft:(B,t)=>`<path d="M${cx} ${t+.8}q-1.2-4 2.6-4.8q-2.4 1.4-1 4.4" fill="${B}"/>`,
   patch:(B,L)=>`<ellipse cx="${cx}" cy="${cy+r*.62}" rx="${r*.5}" ry="${r*.3}" fill="${L}" stroke="none"/>`,
   beak:y=>({top:`<path d="M${cx-6} ${y}C${cx-6} ${y-3.4} ${cx+6} ${y-3.4} ${cx+6} ${y}C${cx+6} ${y+2.6} ${cx-6} ${y+2.6} ${cx-6} ${y}z" fill="#e98a3b"/><path d="M${cx-1.8} ${y-1.2}h.1M${cx+1.8} ${y-1.2}h.1" stroke-width="1.1"/>`, my:y+1.4, mw:4.8, mh:5.4})},
};

/** How far each tall hat rises above where it sits on the head, before hatSvg's ×1.14. */
export const HAT_RISE: Record<"tophat" | "cap" | "beanie" | "crown" | "chef", number> = { tophat: 12.6, cap: 8.4, beanie: 13.4, crown: 10.6, chef: 18.4 };

export function hatSvg(h: BirdHead, TOP: number): string {
  const g=(s: string)=>`<g transform="translate(${cx} ${TOP+1.6}) scale(1.14)">${s}</g>`;
  switch(h){
    case 'tophat': return g(`<rect x="-7.2" y="-12.6" width="14.4" height="11.4" rx="1.2" fill="#3a3532"/><rect x="-7.2" y="-4.8" width="14.4" height="2.4" fill="#d9573d"/><rect x="-11.4" y="-2" width="22.8" height="3.2" rx="1.6" fill="#3a3532"/>`);
    case 'cap': return g(`<path d="M-11.6 1.6a11.6 10 0 0 1 23.2 0z" fill="#4f6bd8"/><path d="M-1 -8.2a1 1 0 0 1 2 0" fill="#3d56b8"/><path d="M0 -8.3v9.8" fill="none" opacity=".35"/><path d="M8.6 .8q8.4-1 11.4 2.6-6.6 1.4-12.4.4z" fill="#3d56b8"/>`);
    case 'beanie': return g(`<path d="M-12.4 2.6a12.4 12 0 0 1 24.8 0z" fill="#93cfae"/><rect x="-13.2" y="-.4" width="26.4" height="4.4" rx="2.2" fill="#7bbd99"/><circle cy="-10.6" r="2.8" fill="#fbf7ee"/><path d="M-5 -6.5v5M0 -8v6.5M5 -6.5v5" fill="none" opacity=".3"/>`);
    case 'crown': return g(`<path d="M-9.6 1.4L-10.6 -8.6-5 -3.6 0 -10.6 5 -3.6 10.6 -8.6 9.6 1.4z" fill="#f0c04a"/><circle cx="0" cy="-2" r="1.3" fill="#d9573d"/><circle cx="-5.6" cy="-1" r="1" fill="#4f6bd8"/><circle cx="5.6" cy="-1" r="1" fill="#4f6bd8"/>`);
    case 'chef': return g(`<path d="M-8.4 2v-5.2a4.8 4.8 0 0 1 2.2-9 5.6 5.6 0 0 1 12.4 0 4.8 4.8 0 0 1 2.2 9V2z" fill="#fff"/><path d="M-8.4 -1.6h16.8M-3 -6v4M3 -6v4" fill="none" opacity=".35"/>`);
    case 'flower': return `<g transform="translate(${cx+10.2} ${TOP+4.2}) rotate(18)"><path d="M-2 3.2q-3.6 1.8-5.2-.4 2.4-2 5.2.4z" fill="#a3b56a"/>${[0,72,144,216,288].map(a=>`<circle cx="${(2.6*Math.cos(a*Math.PI/180)).toFixed(2)}" cy="${(2.6*Math.sin(a*Math.PI/180)).toFixed(2)}" r="2.3" fill="#eea0b8"/>`).join('')}<circle r="1.7" fill="#f0c04a"/></g>`;
    case 'headphones': { const R=r+1.6;
      return `<path d="M${cx-R} ${cy+1}A${R} ${R} 0 0 1 ${cx+R} ${cy+1}" fill="none" stroke-width="4.4"/><path d="M${cx-R} ${cy+1}A${R} ${R} 0 0 1 ${cx+R} ${cy+1}" fill="none" stroke="#3a3532" stroke-width="2.2"/>`+
        [-1,1].map(s=>`<rect x="${cx+s*(r+1.4)-2.8}" y="${cy-4.6}" width="5.6" height="10.6" rx="2.6" fill="#3a3532"/>`).join(''); }
  }
  return '';
}
export function faceAccSvg(f: BirdFace, ex: number[], ey: number, er: number): string {
  const R=er+1.5;
  if(f==='specs') return ex.map(x=>`<circle cx="${x}" cy="${ey}" r="${R}" fill="rgba(255,255,255,.22)"/>`).join('')+`<path d="M${ex[0]+R} ${ey}Q${cx} ${ey-1.6} ${ex[1]-R} ${ey}" fill="none"/>`;
  if(f==='monocle'){const x=ex[1];return `<circle cx="${x}" cy="${ey}" r="${R}" fill="rgba(255,255,255,.22)"/><path d="M${x+R*.7} ${ey+R*.7}q2.4 4.4-.6 8.6" fill="none" stroke="#c9a227" stroke-width="1"/>`;}
  if(f==='halfmoons') return ex.map(x=>`<path d="M${x-R} ${ey+.8}H${x+R}A${R} ${R} 0 0 1 ${x-R} ${ey+.8}Z" fill="rgba(255,255,255,.3)"/>`).join('')+`<path d="M${ex[0]+R} ${ey+.8}H${ex[1]-R}" fill="none"/>`;
  if(f==='shades'){
    const W=R*2+.6, H=R*1.45;
    const lens=(x: number)=>`<path d="M${x-W/2} ${ey-H*.48}h${W}l-.4 ${H*.55}q-.4 ${H*.45}-${H*.45} ${H*.45}h-${(W-1-H*.9).toFixed(2)}q-${H*.45} 0-${H*.45}-${H*.45}z" fill="#2f2a26"/><path d="M${x-W/2+1.2} ${ey-H*.12}l${W*.28} -.8" fill="none" stroke="#fff" stroke-width=".9" opacity=".85"/>`;
    return `<g class="shades">${ex.map(lens).join('')}<path d="M${ex[0]+W/2} ${ey-H*.3}H${ex[1]-W/2}" fill="none"/></g>`;
  }
  return '';
}

