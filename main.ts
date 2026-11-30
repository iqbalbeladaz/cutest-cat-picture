// Cutest Cat Picture Showdown — make.fun entry
// A deterministic program that paints one irresistibly cute kitten portrait
// and writes it to /output/entry.png (1024x1024 PNG, <= 1 MiB).
//
// Everything is drawn procedurally with Node's standard library only:
// no network, no external files, no randomness — a fixed seed drives every
// fur stroke, so two runs produce byte-identical output.
//
// Scene: a fluffy ginger kitten in close-up, huge glossy amber eyes looking
// up at the viewer, a butterfly resting on one ear, a ball of yarn at its
// paw — warm morning light, soft pastel bokeh, one clear idea in the frame.

import * as fs from "node:fs";
import * as zlib from "node:zlib";

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32) — the only source of "randomness".
// ---------------------------------------------------------------------------
function mulberry32(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261201);

// ---------------------------------------------------------------------------
// Canvas: supersampled RGBA float buffer, composited with source-over.
// Output is 1024x1024; we paint at 2x and box-downsample for smooth edges.
// ---------------------------------------------------------------------------
const W = 1024;
const H = 1024;
const SS = 2; // supersample factor
const SW = W * SS;
const SH = H * SS;
const buf = new Float32Array(SW * SH * 4);

type RGB = [number, number, number];

function hex(h: string): RGB {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
function mix(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
function smooth(t: number): number {
  t = clamp01(t);
  return t * t * (3 - 2 * t);
}

// Blend one device pixel (source-over).
function px(dx: number, dy: number, c: RGB, a: number): void {
  if (dx < 0 || dy < 0 || dx >= SW || dy >= SH || a <= 0) return;
  const i = (dy * SW + dx) * 4;
  const ia = 1 - a;
  buf[i] = c[0] * a + buf[i] * ia;
  buf[i + 1] = c[1] * a + buf[i + 1] * ia;
  buf[i + 2] = c[2] * a + buf[i + 2] * ia;
  buf[i + 3] = a + buf[i + 3] * ia;
}

// Fill an ellipse in 1024-space coordinates.
function ellipse(cx: number, cy: number, rx: number, ry: number, c: RGB, a: number): void {
  const x0 = Math.max(0, Math.floor((cx - rx) * SS));
  const x1 = Math.min(SW - 1, Math.ceil((cx + rx) * SS));
  const y0 = Math.max(0, Math.floor((cy - ry) * SS));
  const y1 = Math.min(SH - 1, Math.ceil((cy + ry) * SS));
  const Rxs = rx * SS;
  const Rys = ry * SS;
  const Cxs = cx * SS;
  const Cys = cy * SS;
  for (let y = y0; y <= y1; y++) {
    const ny = (y + 0.5 - Cys) / Rys;
    const ny2 = ny * ny;
    if (ny2 > 1) continue;
    const dxMax = Rxs * Math.sqrt(1 - ny2);
    const xa = Math.max(x0, Math.ceil(Cxs - dxMax - 0.5));
    const xb = Math.min(x1, Math.floor(Cxs + dxMax - 0.5));
    for (let x = xa; x <= xb; x++) px(x, y, c, a);
  }
}

// Soft radial blob: colour fades smoothly to transparent at radius r.
function blob(cx: number, cy: number, r: number, c: RGB, a: number): void {
  const x0 = Math.max(0, Math.floor((cx - r) * SS));
  const x1 = Math.min(SW - 1, Math.ceil((cx + r) * SS));
  const y0 = Math.max(0, Math.floor((cy - r) * SS));
  const y1 = Math.min(SH - 1, Math.ceil((cy + r) * SS));
  const R = r * SS;
  const Cx = cx * SS;
  const Cy = cy * SS;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x + 0.5 - Cx, y + 0.5 - Cy) / R;
      if (d >= 1) continue;
      px(x, y, c, a * (1 - smooth(d)));
    }
  }
}

// Vertical gradient over the whole canvas.
function vgrad(top: RGB, mid: RGB, bot: RGB): void {
  for (let y = 0; y < SH; y++) {
    const t = y / (SH - 1);
    const c = t < 0.55 ? mix(top, mid, t / 0.55) : mix(mid, bot, (t - 0.55) / 0.45);
    for (let x = 0; x < SW; x++) px(x, y, c, 1);
  }
}

// Fill a polygon (1024-space points) with even-odd scanlines.
function poly(pts: [number, number][], c: RGB, a: number): void {
  const P = pts.map(([x, y]) => [x * SS, y * SS] as [number, number]);
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const [, y] of P) {
    yMin = Math.min(yMin, y);
    yMax = Math.max(yMax, y);
  }
  for (let y = Math.max(0, Math.floor(yMin)); y <= Math.min(SH - 1, Math.ceil(yMax)); y++) {
    const yc = y + 0.5;
    const xs: number[] = [];
    for (let i = 0; i < P.length; i++) {
      const [x1, y1] = P[i];
      const [x2, y2] = P[(i + 1) % P.length];
      if ((y1 <= yc && y2 > yc) || (y2 <= yc && y1 > yc)) {
        xs.push(x1 + ((yc - y1) / (y2 - y1)) * (x2 - x1));
      }
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let x = Math.max(0, Math.ceil(xs[k] - 0.5)); x <= Math.min(SW - 1, Math.floor(xs[k + 1] - 0.5)); x++) {
        px(x, y, c, a);
      }
    }
  }
}

// Sample a quadratic bezier into a polyline.
function quad(p0: [number, number], p1: [number, number], p2: [number, number], n = 26): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push([
      u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
      u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
    ]);
  }
  return out;
}

// Thick line (1024-space) drawn as stamped circles — smooth round caps.
function line(x1: number, y1: number, x2: number, y2: number, w: number, c: RGB, a: number): void {
  const len = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(1, Math.ceil((len * SS) / (w * SS * 0.45)));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    ellipse(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, w / 2, w / 2, c, a);
  }
}

// Thick quadratic curve.
function curve(p0: [number, number], p1: [number, number], p2: [number, number], w: number, c: RGB, a: number): void {
  const pts = quad(p0, p1, p2, 40);
  for (let i = 0; i + 1 < pts.length; i++) {
    line(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], w, c, a);
  }
}

// Four-point sparkle.
function sparkle(cx: number, cy: number, r: number, c: RGB, a: number): void {
  const pts: [number, number][] = [];
  const N = 16;
  for (let i = 0; i < N; i++) {
    const ang = (i / N) * Math.PI * 2;
    const rr = i % 2 === 0 ? r : r * 0.22;
    pts.push([cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr]);
  }
  poly(pts, c, a);
}

// ---------------------------------------------------------------------------
// Palette — warm morning light, cream + ginger + soft pink.
// ---------------------------------------------------------------------------
const CREAM = hex("#fff6e3");
const CREAM2 = hex("#ffe3b8");
const FUR = hex("#f6a95c"); // ginger
const FUR_D = hex("#e08a35"); // deeper ginger
const FUR_L = hex("#ffd9a0"); // pale ginger / cream fur
const FUR_CREAM = hex("#fff1d6");
const PINK = hex("#f7a8b8");
const PINK_D = hex("#ef7f96");
const NOSE = hex("#f27d92");
const BROWN = hex("#6b4226");
const DARK = hex("#3a2a1e");
const WHITE = hex("#ffffff");
const AMBER = hex("#f5a623");
const AMBER_D = hex("#c97b12");
const CORAL = hex("#ef6f6c");
const CORAL_D = hex("#d14f4c");

// ---------------------------------------------------------------------------
// Background: warm gradient, sun glow, pastel bokeh, sparkles, vignette.
// ---------------------------------------------------------------------------
function paintBackground(): void {
  vgrad(hex("#fff8e6"), hex("#ffe9c4"), hex("#ffdcae"));

  // Big soft sun glow behind the kitten.
  blob(512, 430, 470, hex("#fffdf4"), 0.85);
  blob(512, 430, 330, hex("#ffffff"), 0.55);

  // Pastel bokeh — deterministic placement.
  const bokeh: [number, number, number, string, number][] = [
    [150, 180, 46, "#ffb3c6", 0.20],
    [880, 150, 60, "#bfe8d8", 0.20],
    [920, 420, 34, "#ffd166", 0.22],
    [110, 470, 40, "#c3d9ff", 0.20],
    [850, 760, 52, "#ffc9dd", 0.18],
    [140, 800, 38, "#d8f3dc", 0.20],
    [760, 90, 26, "#ffe066", 0.25],
    [240, 90, 24, "#ffc9dd", 0.22],
    [960, 620, 30, "#bfe8d8", 0.18],
    [60, 620, 26, "#ffd166", 0.20],
    [330, 60, 20, "#c3d9ff", 0.22],
    [660, 950, 44, "#ffb3c6", 0.14],
  ];
  for (const [x, y, r, col, a] of bokeh) {
    blob(x, y, r, hex(col), a);
    blob(x, y, r * 0.55, hex("#ffffff"), a * 0.5);
  }

  // Tiny sparkles.
  sparkle(205, 250, 13, WHITE, 0.55);
  sparkle(830, 300, 11, WHITE, 0.5);
  sparkle(905, 540, 9, WHITE, 0.45);
  sparkle(120, 340, 9, WHITE, 0.45);
  sparkle(700, 130, 10, WHITE, 0.5);
}

// ---------------------------------------------------------------------------
// The kitten.
// ---------------------------------------------------------------------------
function ear(cx: number, tipX: number, tipY: number, flip: boolean): void {
  // Outer ear: a rounded triangle built from two quadratic edges.
  const baseL: [number, number] = [cx - 78, 300];
  const baseR: [number, number] = [cx + 78, 300];
  const tip: [number, number] = [tipX, tipY];
  const left = quad(baseL, [cx - 96, 210], tip, 18);
  const right = quad(tip, [cx + 96, 210], baseR, 18);
  const shape = [...left, ...right.slice(1)];
  poly(shape, FUR, 1);
  // Inner ear, soft pink with a pale rim.
  const inL: [number, number] = [cx - 48, 285];
  const inR: [number, number] = [cx + 48, 285];
  const inTip: [number, number] = [tipX + (flip ? -8 : 8), tipY + 42];
  const iLeft = quad(inL, [cx - 58, 225], inTip, 14);
  const iRight = quad(inTip, [cx + 58, 225], inR, 14);
  poly([...iLeft, ...iRight.slice(1)], PINK, 0.95);
  poly([...iLeft, ...iRight.slice(1)], hex("#fbd3dc"), 0.35);
  // Ear fur tufts at the base.
  for (let i = 0; i < 7; i++) {
    const t = rand();
    const x = cx - 55 + t * 110;
    line(x, 292, x + (rand() - 0.5) * 26, 292 - 16 - rand() * 14, 5, FUR_L, 0.8);
  }
}

function furTuft(cx: number, cy: number, ang: number, len: number, c: RGB, a: number): void {
  const dx = Math.cos(ang);
  const dy = Math.sin(ang);
  line(cx, cy, cx + dx * len, cy + dy * len, 5.5, c, a);
}

function paintKitten(): void {
  // Ground shadow.
  blob(512, 985, 330, hex("#b98a5a"), 0.16);
  blob(512, 985, 240, hex("#b98a5a"), 0.12);

  // Body / fluffy chest peeking in at the bottom.
  ellipse(512, 1040, 390, 270, FUR_CREAM, 1);
  ellipse(512, 1040, 390, 270, FUR, 0.14);
  ellipse(512, 1010, 300, 190, FUR_L, 0.55);

  // Ears (behind the head).
  ear(330, 296, 128, false);
  ear(694, 728, 128, true);

  // Head: big soft ellipse with a warm vertical gradient feel.
  ellipse(512, 480, 302, 288, FUR, 1);
  ellipse(512, 500, 286, 268, FUR_L, 0.55);
  ellipse(512, 520, 250, 235, FUR_CREAM, 0.5);

  // Cheek fluff tufts.
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    const ang = Math.PI * (0.72 + t * 0.28);
    furTuft(512 + Math.cos(ang) * 292, 480 + Math.sin(ang) * 278, ang + 0.25, 20 + rand() * 10, FUR, 0.7);
  }
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    const ang = Math.PI * (1.0 - t * 0.28);
    furTuft(512 + Math.cos(ang) * 292, 480 + Math.sin(ang) * 278, ang - 0.25, 20 + rand() * 10, FUR, 0.7);
  }

  // Forehead tabby stripes — soft, curved, low contrast.
  curve([440, 268], [470, 300], [486, 332], 15, FUR_D, 0.5);
  curve([512, 258], [512, 296], [512, 330], 15, FUR_D, 0.5);
  curve([584, 268], [554, 300], [538, 332], 15, FUR_D, 0.5);
  curve([408, 300], [440, 326], [462, 352], 11, FUR_D, 0.35);
  curve([616, 300], [584, 326], [562, 352], 11, FUR_D, 0.35);

  // Muzzle: pale cream patch around nose and mouth.
  ellipse(512, 612, 112, 80, FUR_CREAM, 0.95);
  ellipse(512, 600, 84, 58, hex("#fffaf0"), 0.8);

  // Blush.
  blob(352, 566, 52, PINK, 0.5);
  blob(672, 566, 52, PINK, 0.5);

  // ---- Eyes: the stars of the picture. Big, glossy, amber, looking up. ----
  for (const side of [-1, 1]) {
    const ex = 512 + side * 122;
    const ey = 468;
    // Eye white (barely visible crescent under the lid).
    ellipse(ex, ey, 66, 80, WHITE, 1);
    // Iris: amber radial feel via layered ellipses.
    ellipse(ex, ey + 2, 60, 74, AMBER_D, 1);
    ellipse(ex, ey + 2, 52, 66, AMBER, 1);
    ellipse(ex, ey - 6, 40, 52, hex("#ffc94d"), 0.9);
    ellipse(ex, ey - 12, 26, 34, hex("#ffe08a"), 0.8);
    // Iris fibres: fine darker spokes.
    for (let i = 0; i < 22; i++) {
      const a = (i / 22) * Math.PI * 2 + rand() * 0.1;
      const r0 = 12 + rand() * 6;
      const r1 = 48 + rand() * 6;
      line(
        ex + Math.cos(a) * r0,
        ey + 2 + Math.sin(a) * r0 * 1.15,
        ex + Math.cos(a) * r1,
        ey + 2 + Math.sin(a) * r1 * 1.15,
        2.5,
        hex("#b96f0e"),
        0.35,
      );
    }
    // Pupil: tall soft vertical oval.
    ellipse(ex, ey + 2, 17, 46, hex("#2b1a10"), 1);
    ellipse(ex, ey + 2, 17, 46, hex("#000000"), 0.55);
    // Catchlights: one big, one small — the gloss that makes eyes alive.
    ellipse(ex - 22, ey - 26, 15, 15, WHITE, 0.98);
    ellipse(ex + 20, ey + 24, 7, 7, WHITE, 0.9);
    // Upper lash line: a soft dark arc hugging the top of the eye.
    curve([ex - 62, ey - 38], [ex, ey - 84], [ex + 62, ey - 38], 7, BROWN, 0.85);
    // Lower lid shadow.
    curve([ex - 48, ey + 62], [ex, ey + 78], [ex + 48, ey + 62], 4, FUR_D, 0.4);
  }

  // ---- Nose, mouth, tongue. ----
  // Nose: soft rounded triangle.
  const noseTop: [number, number] = [512, 566];
  const noseL: [number, number] = [486, 592];
  const noseR: [number, number] = [538, 592];
  poly(
    [
      ...quad(noseL, [496, 566], noseTop, 8),
      ...quad(noseTop, [528, 566], noseR, 8),
      ...quad(noseR, [512, 606], noseL, 10).slice(1),
    ],
    NOSE,
    1,
  );
  ellipse(512, 578, 20, 9, hex("#ff9fb0"), 0.9); // nose shine
  // Philtrum + mouth ("w" shape).
  line(512, 596, 512, 614, 4, BROWN, 0.8);
  curve([512, 614], [492, 634], [470, 622], 4.5, BROWN, 0.85);
  curve([512, 614], [532, 634], [554, 622], 4.5, BROWN, 0.85);
  // Tiny tongue peeking out — the detail that makes people smile.
  ellipse(512, 640, 17, 13, PINK_D, 1);
  ellipse(512, 636, 12, 8, hex("#ff9fb0"), 0.9);

  // ---- Whiskers: long, fine, gently curved. ----
  for (const side of [-1, 1]) {
    const bx = 512 + side * 150;
    curve([bx, 566], [bx + side * 90, 556], [bx + side * 185, 540], 3.5, hex("#fffaf0"), 0.9);
    curve([bx, 588], [bx + side * 92, 590], [bx + side * 190, 596], 3.5, hex("#fffaf0"), 0.9);
    curve([bx, 608], [bx + side * 88, 622], [bx + side * 180, 646], 3.5, hex("#fffaf0"), 0.9);
  }

  // ---- Fur texture: hundreds of short strokes along the head's edge. ----
  for (let i = 0; i < 260; i++) {
    const a = rand() * Math.PI * 2;
    // Skip the bottom where the chest meets the head, and the top centre
    // (between the ears) so the silhouette stays soft, not spiky.
    if (a > Math.PI * 0.18 && a < Math.PI * 0.82) continue;
    if (a > Math.PI * 1.28 && a < Math.PI * 1.72) continue;
    const rr = 0.88 + rand() * 0.11;
    const x = 512 + Math.cos(a) * 302 * rr;
    const y = 480 + Math.sin(a) * 288 * rr;
    const len = 8 + rand() * 10;
    const col = rand() < 0.5 ? FUR_D : FUR_L;
    line(x, y, x + Math.cos(a) * len, y + Math.sin(a) * len, 3.5, col, 0.22 + rand() * 0.2);
  }
  // Forehead fluff between the ears.
  for (let i = 0; i < 60; i++) {
    const x = 400 + rand() * 224;
    const y = 210 + rand() * 60;
    line(x, y, x + (rand() - 0.5) * 10, y - 8 - rand() * 10, 3.5, rand() < 0.5 ? FUR_D : FUR_L, 0.4);
  }

  // Warm rim light on the right side of the face.
  for (let i = 0; i < 40; i++) {
    const a = -0.5 + rand() * 1.1;
    const x = 512 + Math.cos(a) * 296;
    const y = 480 + Math.sin(a) * 282;
    line(x, y, x + Math.cos(a) * 12, y + Math.sin(a) * 12, 4, hex("#ffe9bd"), 0.5);
  }
}

// ---------------------------------------------------------------------------
// Butterfly on the right ear + yarn ball at the paw — the little story.
// ---------------------------------------------------------------------------
function paintButterfly(): void {
  // A small orange butterfly resting on the right ear tip, wings half-open.
  const bx = 714;
  const by = 148;
  // Upper wings: tilted ellipses with a thin dark rim and a pale inner glow.
  for (const side of [-1, 1]) {
    const wx = bx + side * 28;
    const wy = by - 18;
    // Dark rim (slightly larger, rotated by drawing two offset ellipses).
    ellipse(wx, wy, 25, 34, hex("#3a2a1e"), 1);
    ellipse(wx, wy, 21, 30, hex("#ff9f43"), 1);
    ellipse(wx - side * 3, wy - 8, 12, 16, hex("#ffc46b"), 0.95);
    ellipse(wx + side * 6, wy - 9, 4.5, 4.5, WHITE, 0.85);
    // Lower wings, smaller.
    ellipse(wx + side * 5, by + 20, 14, 16, hex("#3a2a1e"), 1);
    ellipse(wx + side * 5, by + 20, 11, 13, hex("#ff9f43"), 1);
  }
  // Slim dark body + antennae with dotted tips.
  ellipse(bx, by + 2, 5, 15, hex("#3a2a1e"), 1);
  curve([bx - 3, by - 10], [bx - 12, by - 28], [bx - 20, by - 32], 2.5, DARK, 0.9);
  curve([bx + 3, by - 10], [bx + 12, by - 28], [bx + 20, by - 32], 2.5, DARK, 0.9);
  ellipse(bx - 20, by - 32, 3, 3, DARK, 1);
  ellipse(bx + 20, by - 32, 3, 3, DARK, 1);
}

function paintYarnAndPaw(): void {
  // Yarn ball, bottom-left, with wound strands.
  const yx = 205;
  const yy = 905;
  ellipse(yx, yy, 88, 82, CORAL_D, 1);
  ellipse(yx, yy, 80, 74, CORAL, 1);
  ellipse(yx - 18, yy - 20, 52, 42, hex("#ff8a86"), 0.8);
  for (let i = 0; i < 5; i++) {
    const y = yy - 48 + i * 22;
    curve([yx - 68, y], [yx, y + 12], [yx + 68, y - 2], 5, CORAL_D, 0.35);
  }
  for (let i = 0; i < 4; i++) {
    const x = yx - 42 + i * 28;
    curve([x, yy - 62], [x + 10, yy], [x - 4, yy + 62], 5, CORAL_D, 0.28);
  }
  // Loose strand curling from the ball toward the paw.
  curve([yx + 70, yy + 30], [340, 965], [470, 935], 5, CORAL, 0.95);
  curve([yx + 70, yy + 30], [340, 965], [470, 935], 2.5, CORAL_D, 0.5);
  curve([470, 935], [540, 925], [600, 935], 5, CORAL, 0.95);

  // One little paw resting at bottom-centre-right, toe beans showing.
  ellipse(660, 935, 72, 46, FUR_L, 0.95);
  ellipse(660, 925, 30, 19, PINK, 0.95); // main pad
  ellipse(632, 900, 11, 12, PINK, 0.95);
  ellipse(660, 894, 11, 12, PINK, 0.95);
  ellipse(688, 900, 11, 12, PINK, 0.95);
  // Toe separations.
  line(646, 902, 650, 922, 3, FUR_D, 0.4);
  line(674, 902, 670, 922, 3, FUR_D, 0.4);
}

// ---------------------------------------------------------------------------
// Downsample, PNG-encode (adaptive per-row filters), write /output/entry.png.
// ---------------------------------------------------------------------------
const CRC_TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(data.length, 0);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 8 + data.length);
  return out;
}

function encodePNG(w: number, h: number, rgb: Buffer): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  const prev = Buffer.alloc(w * 3);
  for (let y = 0; y < h; y++) {
    const row = rgb.subarray(y * w * 3, (y + 1) * w * 3);
    let bestFilter = 0;
    let bestScore = Infinity;
    let best: Buffer | null = null;
    for (let f = 0; f < 5; f++) {
      const fb = Buffer.alloc(w * 3);
      for (let x = 0; x < w * 3; x++) {
        const left = x >= 3 ? row[x - 3] : 0;
        const up = prev[x];
        const upLeft = x >= 3 ? prev[x - 3] : 0;
        let pred = 0;
        if (f === 1) pred = left;
        else if (f === 2) pred = up;
        else if (f === 3) pred = (left + up) >> 1;
        else if (f === 4) {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        }
        fb[x] = (row[x] - pred) & 0xff;
      }
      let score = 0;
      for (let x = 0; x < w * 3; x++) {
        const s = fb[x] >= 128 ? fb[x] - 256 : fb[x];
        score += Math.abs(s);
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = f;
        best = fb;
      }
    }
    raw[y * (w * 3 + 1)] = bestFilter;
    best!.copy(raw, y * (w * 3 + 1) + 1);
    row.copy(prev);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

function main(): void {
  paintBackground();
  paintKitten();
  paintButterfly();
  paintYarnAndPaw();

  // Box-downsample 2x -> 1x.
  const rgb = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const i = ((y * SS + dy) * SW + (x * SS + dx)) * 4;
          r += buf[i];
          g += buf[i + 1];
          b += buf[i + 2];
        }
      }
      const o = (y * W + x) * 3;
      const n = SS * SS;
      rgb[o] = Math.round((r / n) * 255);
      rgb[o + 1] = Math.round((g / n) * 255);
      rgb[o + 2] = Math.round((b / n) * 255);
    }
  }

  const png = encodePNG(W, H, rgb);
  fs.mkdirSync("/output", { recursive: true });
  fs.writeFileSync("/output/entry.png", png);
  console.log(`wrote /output/entry.png ${png.length} bytes (${W}x${H})`);
}

main();
