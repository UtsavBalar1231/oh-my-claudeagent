import type { MascotName, MascotState } from "./mascots.ts";
import { type Pixels, pngOf, type Rgb } from "./png.ts";

// The agents as 8-bit characters on a 24 by 24 grid: one body and one face a state, a tool in eight poses a
// role. Their colors are fixed RGB, the one exception to theme keys.
export const SIDE = 24;
/** A working loop: three rounds of the eight poses, with a blink at its end. */
export const LOOP = 24;
export const LOOP_MS = 110;

type Run = readonly [y: number, x: number, pixels: string];
type Layer = readonly Run[];

const rows = (from: number, to: number, x: number, pixels: string): Run[] => Array.from({ length: to - from + 1 }, (_, at) => [from + at, x, pixels] as const);
const move = (layer: Layer, dx: number, dy: number): Layer => layer.map(([y, x, pixels]) => [y + dy, x + dx, pixels] as const);

const SHARED: Readonly<Record<string, Rgb>> = {
  e: 0x2b2840,
  p: 0xff9aae,
  K: 0x34324a,
  G: 0x7a8099,
  S: 0xc4c8d6,
  Y: 0xffd447,
  O: 0xff9f43,
  R: 0xe5484d,
  B: 0x9a6a3f,
  T: 0xd8b76e,
  U: 0x3e7bea,
  C: 0xa8e6ff,
  N: 0xfff7e0,
  V: 0x34c26b,
  W: 0xffffff,
  Z: 0x9289f2,
};

const BODY: Layer = [
  [7, 6, "oooooooo"],
  [8, 4, "oobbbbbbbboo"],
  [9, 3, "obbbbbbbbbbbbo"],
  [10, 2, "obblllbbbbbbbbbo"],
  [11, 2, "obllbbbbbbbbbbbo"],
  [12, 2, "oblbbbbbbbbbbbbo"],
  ...rows(13, 17, 2, "obbbbbbbbbbbbbbo"),
  [18, 2, "obbbbbbbbbbbbbso"],
  [19, 3, "obbbbbbbbbssso"],
  [20, 4, "oossssssssoo"],
];
const FEET: Layer = [
  [21, 5, "oooooooooo"],
  [22, 5, "osso..osso"],
  [23, 5, "oooo..oooo"],
];
const BLUSH: Layer = [...rows(16, 17, 3, "pp"), ...rows(16, 17, 15, "pp")];
const SMILE: Layer = [
  [17, 8, "e..e"],
  [18, 9, "ee"],
];
const both = (eye: Layer): Layer => [...eye, ...move(eye, 7, 0)];
const FACES: Readonly<Record<MascotState | "blink", Layer>> = {
  working: [...both([...rows(13, 14, 5, "eWW"), ...rows(15, 16, 5, "eee")]), ...SMILE],
  blink: [...both([[15, 5, "eee"]]), ...SMILE],
  done: [...both([[13, 6, "e"], [14, 5, "eee"], [15, 5, "e.e"]]), ...SMILE],
  failed: [[13, 5, "ee"], [14, 6, "ee"], [15, 5, "ee"], [13, 13, "ee"], [14, 12, "ee"], [15, 13, "ee"], [17, 9, "ee"], [18, 8, "e..e"]],
  idle: [...both([[14, 5, "e.e"], [15, 5, "eee"]]), [18, 9, "ee"]],
};
const SIGNS: Readonly<Record<MascotState, Layer>> = {
  working: [],
  done: [[3, 1, "Y"], [4, 0, "YWY"], [5, 1, "Y"]],
  failed: [[10, 1, "C"], [11, 1, "C"], [12, 0, "CCU"], [13, 0, "WCU"], [14, 0, "UUU"]],
  idle: [[0, 0, "ZZZZ"], [1, 2, "Z"], [2, 1, "Z"], [3, 0, "ZZZZ"]],
};

const HARD_HAT: Layer = [
  [2, 7, "KKKKKK"],
  [3, 5, "KKYYOOYYKK"],
  [4, 4, "KYYYYOOYYYYK"],
  [5, 4, "KYWYYOOYYYYK"],
  [6, 3, "KYYWYYOOYYYYYK"],
  [7, 3, "KYYYYYOOYYYYYK"],
  [8, 1, "KKKKKKKKKKKKKKKKKK"],
  [9, 1, "KYYYYYYYYYYYYYYYYK"],
  [10, 2, "KKKKKKKKKKKKKKKK"],
];
const SUN_HAT: Layer = [
  [2, 7, "KKKKKK"],
  [3, 6, "KTTTTTTK"],
  [4, 5, "KTTWTTTTTK"],
  [5, 5, "KTTTTTTTTK"],
  [6, 5, "KBBBBBBBBK"],
  [7, 1, "KKKKBBBBBBBBBBKKKK"],
  [8, 0, "KTTTTTTTTTTTTTTTTTTK"],
  [9, 1, "KKKKKKKKKKKKKKKKKK"],
];
const GOGGLES: Layer = [
  [7, 4, "KKKKKKKKKKKK"],
  [8, 3, "KKCCWCKKCCWCKK"],
  [9, 3, "KKCWCCKKCWCCKK"],
  [10, 3, "KKKKKKKKKKKKKK"],
];
const CROWN: Layer = [
  [2, 4, "K....KK....K"],
  [3, 3, "KYK..KYYK..KYK"],
  [4, 3, "KYYKKYYYYKKYYK"],
  [5, 3, "KYYYYYYYYYYYYK"],
  [6, 3, "KYRYYYUUYYYRYK"],
  [7, 3, "KOOOOOOOOOOOOK"],
  [8, 4, "KKKKKKKKKKKK"],
];
const ring = (x: number): Layer => [[12, x, "SSSSS"], ...rows(13, 16, x, "S...S"), [17, x, "SSSSS"]];
const GLASSES: Layer = [...ring(4), ...ring(11), [14, 9, "SS"]];

const FIST: Layer = [
  [17, 17, "obbbo"],
  [18, 17, "ooooo"],
];
const HAMMER: Layer = [[9, 17, "KKKKKKK"], [10, 17, "KSSSSSK"], [11, 17, "KGGGGGK"], [12, 17, "KKKBKKK"], ...rows(13, 15, 19, "KBK"), [16, 17, "oooBK"], ...FIST];
const HAMMER_HIGH: Layer = [...move(HAMMER.slice(0, 4), 0, -2), ...rows(11, 15, 19, "KBK"), [16, 17, "oooBK"], ...FIST];
const HAMMER_MID: Layer = [
  [8, 19, "KK"],
  [9, 18, "KSSK"],
  [10, 18, "KGSSK"],
  [11, 19, "KGSSK"],
  [12, 19, "KBGSK"],
  [13, 18, "KBKKGK"],
  [14, 18, "KBK.KK"],
  [15, 17, "KBK"],
  [16, 17, "oBooo"],
  ...FIST,
];
const HAMMER_LOW: Layer = [[12, 20, "KKKK"], ...rows(13, 14, 20, "KSGK"), [15, 17, "oooKSGK"], [16, 17, "obbBSGK"], [17, 17, "ooooSGK"], [18, 20, "KKKK"]];
const SPARKS: Layer = [[20, 19, "Y"], [20, 21, "Y"], [20, 23, "Y"], [22, 20, "Y"], [22, 22, "Y"]];

const SPYGLASS: Layer = [
  [13, 18, "KKKKKK"],
  [14, 14, "KKKKKSSSCK"],
  [15, 14, "KGGGKSSSCK"],
  [16, 14, "KGGGKSSSCK"],
  [17, 14, "KKKKKSSSCK"],
  [18, 16, "obbKKKKK"],
  [19, 16, "oooo"],
];
const WRENCH: Layer = [[6, 17, "KKK.KKK"], [7, 17, "KSK.KSK"], [8, 17, "KSKKKSK"], [9, 17, "KSSSSSK"], [10, 18, "KSSSK"], ...rows(11, 15, 19, "KGK"), [16, 17, "oooGK"], ...FIST];
const CLICK: Layer = [[5, 18, "Y"], [4, 20, "Y"], [5, 22, "Y"]];

const BULB: Layer = [[1, 18, "KKKK"], [2, 17, "KYYYYK"], ...rows(3, 4, 16, "KYWYYYYK"), [5, 16, "KYYYYYYK"], [6, 17, "KYYYYK"], [7, 18, "KSSK"], [8, 18, "KGGK"], [9, 19, "KK"]];
const BLUEPRINT: Layer = [[15, 16, "KKKKKKKK"], [16, 16, "KUWWWUCK"], [17, 16, "KUUUUUCK"], [18, 16, "KUWWUUCK"], [19, 16, "KKKKKKKK"]];
const GLOW: Layer = [...rows(3, 4, 18, "WNN"), [5, 18, "NNN"]];
const RAYS: Layer = [[1, 15, "Y"], [4, 14, "Y"]];
const LONG_RAYS: Layer = [[0, 14, "Y"], [1, 15, "Y"], [4, 12, "YYY"]];
const idea = (...light: readonly Layer[]): Layer => [...BULB, ...light.flat(), ...BLUEPRINT];

const CLIPBOARD: Layer = [
  [10, 18, "KGGK"],
  [11, 16, "KKKGGKKK"],
  [12, 16, "KTTKKTTK"],
  [13, 16, "KNNNNNNK"],
  [14, 16, "KNNNNVNK"],
  [15, 16, "KVNNVNNK"],
  [16, 16, "KNVVNNNK"],
  ...rows(17, 20, 16, "KNNNNNNK"),
  [21, 16, "KKKKKKKK"],
];
const pencil = (x: number, y: number): Layer => [[y - 2, x + 2, "OO"], [y - 1, x + 1, "OO"], [y, x, "K"]];
const TICKED: Layer = [...CLIPBOARD, [18, 21, "V"], [19, 17, "V..V"], [20, 18, "VV"]];

const LENS: Layer = [[7, 18, "GGGG"], [8, 17, "GCCCCG"], [9, 16, "GCWWCCCG"], [10, 16, "GCWCCCCG"], [11, 16, "GCCCCCCG"], [12, 17, "GCCCCG"], [13, 18, "GGGG"], ...rows(14, 15, 19, "BB"), [16, 17, "ooBBo"], ...FIST];
const lens = (dx: number, dy: number): Layer => move(LENS, dx, dy);
const BIG_EYE: Layer = [...rows(11, 12, 11, "eeWW"), ...rows(13, 14, 11, "eeee")];

const STAMP: Layer = [
  [8, 18, "KKKK"],
  ...rows(9, 10, 17, "KBBBBK"),
  [11, 16, "obbbKK"],
  [12, 16, "ooooBK"],
  [13, 16, "KKKKKKKK"],
  [14, 16, "KSSSSSSK"],
  [15, 16, "KRRRRRRK"],
  [16, 16, "KKKKKKKK"],
];
const stamp = (dy: number, isMarked: boolean): Layer => [[20, 15, "KKKKKKKKK"], [21, 15, isMarked ? "KNRRRRRNK" : "KNNNNNNNK"], [22, 15, "KNNNNNNNK"], [23, 15, "KKKKKKKKK"], ...move(STAMP, 0, dy)];

const GREEN_BOOK: Layer = [[14, 17, "KKKKKKK"], ...rows(15, 16, 17, "KVVVVNK")];
const SHELF: Layer = [[17, 16, "KKKKKKKK"], ...rows(18, 19, 16, "KUUUUUNK"), [20, 15, "KKKKKKKKK"], ...rows(21, 22, 15, "KRRRRRRNK"), [23, 15, "KKKKKKKKK"]];
const books = (up: number): Layer => [...SHELF, ...(up === 0 ? GREEN_BOOK : [...move(GREEN_BOOK, 0, -up), [17 - up, 17, "KKKKKKK"] as const])];

const CAMERA: Layer = [[12, 17, "KKKK"], [13, 15, "KKKGGKKKK"], [14, 15, "KGGGGGGRK"], [15, 15, "KGGSSSGGK"], [16, 15, "KGSCWCSGK"], [17, 15, "KGSCCCSGK"], [18, 15, "KGGSSSGGK"], [19, 15, "KKKKKKKKK"]];
const camera = (...flash: readonly Run[]): Layer => [...move(CAMERA, 0, -1), ...flash];

const GRIP: Layer = [
  [16, 17, "oBBo"],
  [17, 17, "obbo"],
  [18, 17, "oooo"],
];
const BATON_HIGH: Layer = [...rows(7, 8, 22, "KW"), ...rows(9, 10, 21, "KW"), ...rows(11, 12, 20, "KW"), ...rows(13, 14, 19, "KW"), [15, 18, "KB"], ...GRIP];
const BATON_MID: Layer = [[11, 22, "KW"], [12, 21, "KWW"], [13, 20, "KWW"], [14, 19, "KWW"], [15, 18, "KBW"], ...GRIP];
const BATON_LOW: Layer = [[15, 19, "KKKKK"], [16, 17, "oBBWWWW"], [17, 17, "obbKKKK"], [18, 17, "oooo"]];
const note = (y: number): Layer => [[y, 19, "YY"], ...rows(y + 1, y + 2, 19, "Y"), [y + 3, 18, "YY"]];

type Poses = readonly [Layer, Layer, Layer, Layer, Layer, Layer, Layer, Layer];
/** `done` is the tool as finished work leaves it, where that differs from its first pose. */
type Sprite = { readonly body: Rgb; readonly blush?: Rgb; readonly head?: Layer; readonly glasses?: Layer; readonly poses: Poses; readonly done?: Layer };

export const SPRITES: Readonly<Record<MascotName, Sprite>> = {
  orchestrator: { body: 0x7f7ff5, head: CROWN, poses: [BATON_HIGH, BATON_HIGH, BATON_MID, BATON_LOW, BATON_LOW, BATON_MID, [...BATON_HIGH, ...note(2)], [...BATON_HIGH, ...note(1)]] },
  planner: {
    body: 0x4ccbdd,
    poses: [
      CLIPBOARD,
      [...CLIPBOARD, ...pencil(17, 19)],
      [...CLIPBOARD, [19, 17, "V"], ...pencil(18, 20)],
      [...CLIPBOARD, [19, 17, "V"], [20, 18, "VV"], ...pencil(20, 19)],
      TICKED,
      TICKED,
      TICKED,
      TICKED,
    ],
    done: TICKED,
  },
  analyzer: { body: 0xf7d660, poses: [LENS, lens(-1, 1), lens(-3, 2), [...lens(-7, 3), ...BIG_EYE], [...lens(-7, 3), ...BIG_EYE], lens(-3, 2), lens(-1, 1), LENS] },
  reviewer: { body: 0xf2716b, blush: 0xffa9b8, poses: [stamp(0, false), stamp(-1, false), stamp(-1, false), stamp(2, false), stamp(4, false), stamp(2, true), stamp(0, true), stamp(0, true)], done: stamp(0, true) },
  executor: { body: 0x5ccb80, head: HARD_HAT, poses: [HAMMER, HAMMER, HAMMER_HIGH, HAMMER_HIGH, HAMMER_MID, [...HAMMER_LOW, ...SPARKS], HAMMER_LOW, HAMMER_MID] },
  explorer: {
    body: 0x58a0f5,
    head: SUN_HAT,
    poses: [move(SPYGLASS, 0, 1), move(SPYGLASS, 0, 1), SPYGLASS, move(SPYGLASS, -1, -1), move(SPYGLASS, -2, -2), [...move(SPYGLASS, -2, -2), [12, 20, "W"], [13, 20, "W"]], move(SPYGLASS, -1, -1), SPYGLASS],
  },
  researcher: { body: 0xff9c59, glasses: GLASSES, poses: [books(0), books(0), books(1), books(2), books(3), books(2), books(1), books(0)] },
  architect: { body: 0xc983e8, poses: [idea(), idea(), idea(GLOW), idea(GLOW, RAYS), idea(GLOW, LONG_RAYS), idea(GLOW, LONG_RAYS), idea(GLOW, RAYS), idea(GLOW)] },
  "build-fixer": { body: 0xd2a94a, head: GOGGLES, poses: [WRENCH, move(WRENCH, 0, 1), move(WRENCH, 0, 2), move(WRENCH, 0, 3), [...move(WRENCH, 0, 3), ...CLICK], move(WRENCH, 0, 2), move(WRENCH, 0, 1), WRENCH] },
  viewer: {
    body: 0xf784c2,
    blush: 0xe3559a,
    poses: [
      CAMERA,
      CAMERA,
      camera(),
      camera(),
      camera([8, 19, "Y"], [9, 17, "Y"], [9, 21, "Y"], [10, 19, "WW"]),
      camera([5, 19, "YY"], [6, 17, "Y"], [6, 22, "Y"], [7, 19, "YY"], [8, 18, "YWWY"], [9, 18, "YWWY"], [10, 19, "YY"]),
      camera(),
      CAMERA,
    ],
  },
};

const channels = (rgb: Rgb): readonly [number, number, number] => [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255];
const mix = (rgb: Rgb, to: Rgb, share: number): Rgb => {
  const [r, g, b] = channels(rgb).map((from, at) => Math.round(from + ((channels(to)[at] ?? 0) - from) * share)) as [number, number, number];
  return (r << 16) | (g << 8) | b;
};
const BLACK = 0x000000;
const WHITE = 0xffffff;

// The body stretches up a pixel through the middle of a round; its feet and its belly stay where they are.
const STRETCHED: ReadonlySet<number> = new Set([2, 3, 4]);
const BELLY = 18;

function draw(name: MascotName, state: MascotState, frame: number): Pixels {
  const { body, blush, head = [], glasses = [], poses, done } = SPRITES[name];
  const step = state === "working" ? frame % poses.length : 0;
  const palette: Readonly<Record<string, Rgb>> = { ...SHARED, ...(blush === undefined ? {} : { p: blush }), b: body, o: mix(body, BLACK, 0.48), s: mix(body, BLACK, 0.22), l: mix(body, WHITE, 0.55) };
  const grid: (Rgb | null)[][] = Array.from({ length: SIDE }, () => Array<Rgb | null>(SIDE).fill(null));
  const paint = (layer: Layer, up = 0) => {
    for (const [y, x, pixels] of layer) {
      const row = grid[y - up];
      if (row === undefined) continue;
      for (const [at, key] of [...pixels].entries()) {
        const color = palette[key];
        if (color !== undefined && x + at >= 0 && x + at < SIDE) row[x + at] = color;
      }
    }
  };
  const up = state === "working" && STRETCHED.has(step) ? 1 : 0;
  paint([...FEET, ...BODY]);
  if (up > 0) paint(BODY.filter(([y]) => y < BELLY), up);
  const face = state === "working" && frame >= LOOP - 2 ? FACES.blink : FACES[state];
  paint([...BLUSH, ...glasses, ...face, ...head], up);
  paint(state === "done" ? (done ?? poses[0]) : (poses[step] ?? poses[0]));
  paint(SIGNS[state]);
  return grid;
}

/** Every run a character paints outside the grid, or with a key that names no color; none, or a tool is clipped. */
export function strayRuns(name: MascotName): Run[] {
  const { head = [], glasses = [], poses, done = [] } = SPRITES[name];
  const known = new Set([...Object.keys(SHARED), "b", "o", "s", "l", "."]);
  const layers = [BODY, FEET, BLUSH, head, glasses, ...poses, done, ...Object.values(FACES), ...Object.values(SIGNS)];
  return layers.flat().filter(([y, x, pixels]) => y < 0 || y >= SIDE || x < 0 || x + pixels.length > SIDE || [...pixels].some((key) => !known.has(key)));
}

/** The cells a character's picture takes and the pixels that fill them, each of its own `scale` screen pixels a side. */
export type SpriteBox = { readonly columns: number; readonly rows: number; readonly scale: number; readonly width: number; readonly height: number };

// Twice a common cell, so a terminal that names no size still gets more pixels than it draws.
const UNKNOWN_CELL = { width: 20, height: 40 } as const;

/** The box `rows` tall that holds a whole number of screen pixels to a character's pixel, so no edge blurs. */
export function spriteBox(rows: number, cell: { readonly width: number; readonly height: number } | undefined): SpriteBox {
  const { width, height } = cell !== undefined && cell.width > 0 && cell.height > 0 ? cell : UNKNOWN_CELL;
  const scale = Math.max(1, Math.floor((rows * height) / SIDE));
  const columns = Math.ceil((SIDE * scale) / width);
  return { columns, rows, scale, width: columns * width, height: rows * height };
}

const pictures = new Map<string, string>();

/** One frame as a base64 PNG that fills `box`. */
export function spritePng(name: MascotName, state: MascotState, frame: number, { scale, width, height }: SpriteBox): string {
  const frames = spriteFrames(name, state);
  const at = frame % frames.length;
  const key = `${name}:${state}:${at}:${scale}:${width}x${height}`;
  let png = pictures.get(key);
  if (png === undefined) pictures.set(key, (png = pngOf(frames[at] ?? [], scale, width, height)));
  return png;
}

const drawn = new Map<string, readonly Pixels[]>();

/** Every frame of a character in a state: the whole loop while it works, one picture otherwise. */
export function spriteFrames(name: MascotName, state: MascotState): readonly Pixels[] {
  const key = `${name}:${state}`;
  let frames = drawn.get(key);
  if (frames === undefined) drawn.set(key, (frames = Array.from({ length: state === "working" ? LOOP : 1 }, (_, frame) => draw(name, state, frame))));
  return frames;
}

const POSE_COUNT = 8;
const poses = new Map<string, readonly Pixels[]>();

/** One round of a working loop without its blink, for a surface that is sent every frame at once. */
export function spritePoses(name: MascotName, state: MascotState): readonly Pixels[] {
  const key = `${name}:${state}`;
  let frames = poses.get(key);
  if (frames === undefined) poses.set(key, (frames = spriteFrames(name, state).slice(0, POSE_COUNT)));
  return frames;
}
