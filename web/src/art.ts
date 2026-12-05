// The page's pixel art, drawn here (no image files): the landscape behind the play tab, a block icon for each kind of
// server, and the logo.

import type { Kind } from "./store.ts";

/** A small random number generator, so a seed always draws the same picture. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth heights for `n` columns between `low` and `high`. */
function ridge(n: number, low: number, high: number, rnd: () => number, roughness: number): number[] {
  const points = Array.from({ length: Math.ceil(n / roughness) + 2 }, () => low + rnd() * (high - low));
  return Array.from({ length: n }, (_, x) => {
    const i = Math.floor(x / roughness);
    const f = (x % roughness) / roughness;
    const s = f * f * (3 - 2 * f);
    return Math.round(points[i] * (1 - s) + points[i + 1] * s);
  });
}

/** A landscape of blocks, `seed` choosing its hills. */
export function drawLandscape(canvas: HTMLCanvasElement, seed: number, night = false): void {
  const W = 240;
  const H = 96;
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext("2d")!;
  const rnd = random(seed);
  const px = (x: number, y: number, w: number, h: number, color: string) => {
    c.fillStyle = color;
    c.fillRect(x, y, w, h);
  };
  // the sky, in bands
  const sky = night
    ? ["#0d1030", "#121741", "#182052", "#1f2a63", "#273574", "#2f4085"]
    : ["#5b8fe8", "#6699ee", "#72a4f2", "#80aff5", "#8ebaf7", "#9dc5f9"];
  sky.forEach((color, i) => px(0, i * 10, W, 10, color));
  px(0, sky.length * 10, W, H, sky[sky.length - 1]);
  // the sun, or the moon and stars
  if (night) {
    for (let i = 0; i < 40; i++) px(Math.floor(rnd() * W), Math.floor(rnd() * 40), 1, 1, "#ffffff");
    px(190, 10, 10, 10, "#e8e8f0");
    px(192, 12, 3, 3, "#c8c8d4");
  } else {
    px(186, 8, 14, 14, "#fff3a3");
    px(188, 10, 10, 10, "#fff9d1");
  }
  // clouds
  for (let i = 0; i < 6; i++) {
    const x = Math.floor(rnd() * W);
    const y = 8 + Math.floor(rnd() * 22);
    const w = 16 + Math.floor(rnd() * 22);
    const color = night ? "#3a4790" : "#ffffff";
    px(x, y, w, 4, color);
    px(x + 4, y - 2, w - 10, 2, color);
  }
  // far hills
  const far = ridge(W, 36, 58, rnd, 18);
  far.forEach((h, x) => px(x, h, 1, H - h, night ? "#1b2a4a" : "#7ea6c9"));
  const middle = ridge(W, 46, 66, rnd, 12);
  middle.forEach((h, x) => px(x, h, 1, H - h, night ? "#183d2c" : "#5f9a6b"));
  // the near ground: columns of blocks, 4 pixels wide
  const columns = ridge(W / 4, 58, 80, rnd, 5);
  columns.forEach((h, i) => {
    const x = i * 4;
    const y = Math.round(h / 2) * 2;
    px(x, y, 4, H - y, night ? "#3b2716" : "#8b5a2b");
    for (let d = y + 3; d < H; d += 2) if (rnd() < 0.35) px(x + Math.floor(rnd() * 4), d, 1, 1, night ? "#2d1d10" : "#6f4520");
    for (let d = y + 14; d < H; d += 1) if (rnd() < 0.5) px(x + Math.floor(rnd() * 4), d, 1, 1, night ? "#3a3a3a" : "#7d7d7d");
    px(x, y, 4, 2, night ? "#2f6a22" : "#5fb33d");
    if (rnd() < 0.5) px(x + Math.floor(rnd() * 4), y, 1, 1, night ? "#3f8a2e" : "#78cc52");
    px(x, y + 2, 4, 1, night ? "#25541b" : "#4c9a30");
  });
  // trees, and a purple box on a hill
  const trees = [12, 31, 47];
  for (const i of trees) {
    const x = i * 4;
    const y = Math.round(columns[i] / 2) * 2;
    px(x + 1, y - 10, 2, 10, night ? "#3d2a18" : "#6b4a2b");
    px(x - 4, y - 18, 10, 8, night ? "#1f5218" : "#3e8a2e");
    px(x - 2, y - 21, 6, 3, night ? "#26621d" : "#4fa33a");
  }
  const box = 22;
  const bx = box * 4;
  const by = Math.round(columns[box] / 2) * 2;
  px(bx, by - 7, 7, 7, "#8e55b8");
  px(bx, by - 7, 7, 1, "#b27ad8");
  px(bx, by - 4, 7, 1, "#6a3a8e");
  px(bx + 3, by - 4, 1, 2, "#f0d0ff");
}

/** The colors of each kind's block: its top, its side, the side's speckles. */
const BLOCKS: Record<Kind, [string, string, string]> = {
  vanilla: ["#5fb33d", "#8b5a2b", "#6f4520"],
  paper: ["#f4f4f4", "#dcdcdc", "#bdbdbd"],
  folia: ["#4fa33a", "#3e8a2e", "#2f6a22"],
  purpur: ["#c49ac4", "#a979a9", "#8a5a8a"],
  fabric: ["#e8dcc0", "#d1c3a2", "#b3a27f"],
  quilt: ["#a57de8", "#8a5fd4", "#6a3fb4"],
  forge: ["#5a5a5a", "#454545", "#333333"],
  neoforge: ["#f0893d", "#d86f26", "#a8531a"],
  bedrock: ["#6b6b6b", "#4a4a4a", "#2a2a2a"],
};

const icons = new Map<Kind, string>();

/** A 16-pixel block of `kind`'s colors, as an image's URL. */
export function blockIcon(kind: Kind): string {
  const kept = icons.get(kind);
  if (kept) return kept;
  const canvas = document.createElement("canvas");
  canvas.width = 16;
  canvas.height = 16;
  const c = canvas.getContext("2d")!;
  const [top, side, speck] = BLOCKS[kind];
  const rnd = random(kind.length * 7919 + kind.charCodeAt(0));
  c.fillStyle = side;
  c.fillRect(0, 0, 16, 16);
  c.fillStyle = speck;
  for (let i = 0; i < 26; i++) c.fillRect(Math.floor(rnd() * 16), 4 + Math.floor(rnd() * 12), 1, 1);
  c.fillStyle = top;
  c.fillRect(0, 0, 16, 4);
  for (let x = 0; x < 16; x++) if (rnd() < 0.45) c.fillRect(x, 4, 1, 1 + Math.floor(rnd() * 2));
  c.fillStyle = "rgba(0,0,0,0.35)";
  c.fillRect(0, 15, 16, 1);
  c.fillRect(15, 0, 1, 16);
  c.fillStyle = "rgba(255,255,255,0.25)";
  c.fillRect(0, 0, 16, 1);
  c.fillRect(0, 0, 1, 16);
  const url = canvas.toDataURL();
  icons.set(kind, url);
  return url;
}

/** The logo: a purple box with its lid, 16 pixels, as SVG. */
export const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" shape-rendering="crispEdges">
<rect x="1" y="2" width="14" height="13" fill="#6a3a8e"/>
<rect x="1" y="2" width="14" height="6" fill="#9b5fc8"/>
<rect x="1" y="2" width="14" height="1" fill="#c08ae6"/>
<rect x="1" y="8" width="14" height="1" fill="#4a2466"/>
<rect x="1" y="9" width="14" height="6" fill="#8e55b8"/>
<rect x="6" y="7" width="4" height="4" fill="#4a2466"/>
<rect x="7" y="8" width="2" height="2" fill="#f0d0ff"/>
<rect x="1" y="14" width="14" height="1" fill="#4a2466"/>
</svg>`;

/** The rail's icons, 12 pixels, as SVG: a book (the tutorial) and a gear (the settings). */
const pixels = (rows: string[], colors: Record<string, string>) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" shape-rendering="crispEdges">${rows
    .flatMap((row, y) =>
      [...row].map((ch, x) => (colors[ch] ? `<rect x="${x}" y="${y}" width="1" height="1" fill="${colors[ch]}"/>` : "")),
    )
    .join("")}</svg>`;

export const BOOK = pixels(
  [
    "............",
    ".bbbbbbbbbb.",
    ".bppppppppb.",
    ".bpwwwwwwpb.",
    ".bppppppppb.",
    ".bpwwwwwppb.",
    ".bppppppppb.",
    ".bpwwwwwwpb.",
    ".bppppppppb.",
    ".bbbbbbbbbb.",
    ".ggggggggg..",
    "............",
  ],
  { b: "#5a3a1e", p: "#8b5a2b", w: "#e8d8b0", g: "#3a2410" },
);

export const TORCH = pixels(
  [
    "............",
    ".....rr.....",
    "....rRRr....",
    "....rRRr....",
    ".....rr.....",
    ".....ww.....",
    ".....ww.....",
    ".....ww.....",
    ".....ww.....",
    ".....ww.....",
    ".....ww.....",
    "............",
  ],
  { r: "#a01010", R: "#ff3a2a", w: "#8b5a2b" },
);

export const GEAR = pixels(
  [
    "............",
    ".....gg.....",
    "..g.gggg.g..",
    "...gggggg...",
    "..gggddggg..",
    ".gggd..dggg.",
    ".gggd..dggg.",
    "..gggddggg..",
    "...gggggg...",
    "..g.gggg.g..",
    ".....gg.....",
    "............",
  ],
  { g: "#b8b8b8", d: "#6a6a6a" },
);
