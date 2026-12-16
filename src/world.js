// Hand-designed terrain on one continuous 120x240 grid. y=0 is the start (bottom), the core is near the top.
import { W, H, N, T, CORE, hpFor } from './config.js';
import { hash2, noise2 } from './rng.js';

export const idx = (x, y) => y * W + x;

// Large caverns: [cx, cy, rx, ry]
export const CAVES = [[24, 96, 13, 8], [97, 122, 15, 10], [44, 188, 17, 9], [88, 40, 9, 5], [14, 172, 9, 12], [72, 100, 7, 5]];
// Hidden rooms: sealed cavities with crystals. [cx, cy, halfW, halfH]
export const ROOMS = [[10, 56, 6, 4], [108, 92, 6, 4], [9, 136, 6, 4], [110, 192, 6, 4]];
// Hard walls across the center. Their sides are soft, so there is always a way around.
export const WALLS = [{ y0: 64, y1: 72, span: 36 }, { y0: 146, y1: 156, span: 40 }, { y0: 204, y1: 211, span: 44 }];
export const CHAMBER = { cx: CORE.cx, cy: CORE.cy, rx: 11, ry: 7 };
export const TUTORIAL = { x0: 46, x1: 74, y0: 10, y1: 15 };

// A weak seam from the start to the core. No hard blocks are allowed on it, which guarantees a path.
export function faultX(y) {
  return 60 + 22 * Math.sin(y * 0.045) + 7 * Math.sin(y * 0.13 + 1);
}

function applyFault(cells, y0, y1) {
  for (let y = y0; y <= y1; y++) {
    const fx = Math.round(faultX(y));
    for (let x = fx - 1; x <= fx + 1; x++) if (cells[idx(x, y)] === T.HARD) cells[idx(x, y)] = T.STONE;
  }
}

export function generateWorld(seed) {
  const cells = new Uint8Array(N);
  const inside = (x, y) => x >= 0 && x < W && y >= 0 && y < H;

  // 1. Base material by depth, small air pockets, side biomes.
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const n = noise2(seed, x, y, 7), pocket = noise2(seed + 11, x, y, 5);
    let t;
    if (y < 40) t = n > 0.66 ? T.STONE : T.SOFT;
    else if (y < 120) t = n < 0.3 ? T.SOFT : T.STONE;
    else t = n > 0.72 ? T.HARD : n < 0.22 ? T.SOFT : T.STONE;
    if (y > 22 && pocket > 0.84) t = T.EMPTY;
    if (t && y > 18 && x < 38) { // left: ore veins
      const v = noise2(seed + 2, x, y, 6);
      if (Math.abs(v - 0.5) < 0.035 + 0.05 * (38 - x) / 38) t = T.ORE;
    }
    if (t && y > 18 && x > 82) { // right: explosive fields that chain
      const v = noise2(seed + 3, x, y, 5);
      if (v > 0.68 - 0.06 * (x - 82) / 38) t = T.TNT;
    }
    if (t && y > 18) {
      const r = hash2(seed + 5, x, y);
      if (r < 0.008) t = T.ORE; else if (r < 0.014) t = T.TNT;
    }
    cells[idx(x, y)] = t;
  }

  // 2. Hard walls in the center.
  for (const w of WALLS) for (let y = w.y0; y <= w.y1; y++) for (let x = 0; x < W; x++) {
    const jag = Math.floor(hash2(seed + 7, x >> 1, y) * 5);
    if (Math.abs(x + 0.5 - 60) <= w.span - jag) cells[idx(x, y)] = T.HARD;
  }

  // 3. Caverns.
  for (const [cx, cy, rx, ry] of CAVES) {
    for (let y = cy - ry - 2; y <= cy + ry + 2; y++) for (let x = cx - rx - 2; x <= cx + rx + 2; x++) {
      if (!inside(x, y)) continue;
      const d = ((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2;
      if (d < 1 + (hash2(seed + 9, x, y) - 0.5) * 0.25) cells[idx(x, y)] = T.EMPTY;
    }
  }

  // 4. Guaranteed weak path.
  applyFault(cells, 9, H - 1);

  // 5. Hidden rooms: hard shell, empty inside, crystals in the middle.
  for (const [cx, cy, hw, hh] of ROOMS) {
    for (let y = cy - hh - 2; y <= cy + hh + 2; y++) for (let x = cx - hw - 2; x <= cx + hw + 2; x++) {
      if (!inside(x, y)) continue;
      const inner = Math.abs(x - cx) <= hw && Math.abs(y - cy) <= hh;
      cells[idx(x, y)] = inner ? T.EMPTY : T.HARD;
    }
    for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 2; x <= cx + 2; x++) {
      cells[idx(x, y)] = Math.abs(x - cx) <= 1 && y >= cy ? T.GEM : T.ORE;
    }
  }

  // 6. Start hall and tutorial bricks.
  for (let y = 0; y <= 9; y++) for (let x = 0; x < W; x++) {
    if (Math.abs(x + 0.5 - 60) <= 31 - Math.max(0, y - 5) * 3) cells[idx(x, y)] = T.EMPTY;
  }
  const tu = TUTORIAL;
  for (let y = tu.y0; y <= tu.y1; y++) for (let x = tu.x0; x <= tu.x1; x++) {
    cells[idx(x, y)] = y === tu.y1 && x >= 56 && x <= 64 ? T.ORE : T.SOFT;
  }

  // 7. Core chamber with a hard shell (the fault crosses the shell).
  const ch = CHAMBER;
  for (let y = ch.cy - ch.ry - 4; y <= ch.cy + ch.ry + 4; y++) for (let x = ch.cx - ch.rx - 4; x <= ch.cx + ch.rx + 4; x++) {
    if (!inside(x, y)) continue;
    const d = ((x + 0.5 - ch.cx) / ch.rx) ** 2 + ((y + 0.5 - ch.cy) / ch.ry) ** 2;
    if (d < 1) cells[idx(x, y)] = T.EMPTY; else if (d < 1.7) cells[idx(x, y)] = T.HARD;
  }
  applyFault(cells, ch.cy - ch.ry - 4, Math.min(H - 1, ch.cy + ch.ry + 4));
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) cells[idx(ch.cx + dx, ch.cy + dy)] = T.CORE;

  const hp = new Float32Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const t = cells[idx(x, y)];
    hp[idx(x, y)] = t ? hpFor(t, y) : 0;
  }
  return { cells, hp };
}

export function countBlocks(cells) {
  let n = 0;
  for (let i = 0; i < cells.length; i++) if (cells[i]) n++;
  return n;
}
