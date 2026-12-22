import { expect, test } from "bun:test";
import type { MascotName, MascotState } from "./mascots.ts";
import { LOOP, SIDE, spriteBox, spriteFrames, spritePng, SPRITES, strayRuns } from "./sprites.ts";

const NAMES = Object.keys(SPRITES) as MascotName[];
const STATES: readonly MascotState[] = ["working", "done", "failed", "idle"];

const differing = (a: ReturnType<typeof spriteFrames>[number], b: ReturnType<typeof spriteFrames>[number]): number =>
  a.reduce((sum, row, y) => sum + row.filter((color, x) => color !== b[y]?.[x]).length, 0);

test("no tool, hat or sign runs off the grid or names an unknown color", () => {
  for (const name of NAMES) expect([name, strayRuns(name)]).toEqual([name, []]);
});

test("a character works in a full loop and holds one picture in every other state", () => {
  for (const name of NAMES) {
    expect([name, ...STATES.map((state) => spriteFrames(name, state).length)]).toEqual([name, LOOP, 1, 1, 1]);
    for (const frame of STATES.flatMap((state) => spriteFrames(name, state))) {
      expect([name, frame.length, ...new Set(frame.map((row) => row.length))]).toEqual([name, SIDE, SIDE]);
    }
  }
});

test("a working loop moves at least five of its eight poses and ends in a blink", () => {
  for (const name of NAMES) {
    const frames = spriteFrames(name, "working");
    expect([name, new Set(frames.slice(0, 8).map((frame) => JSON.stringify(frame))).size >= 5]).toEqual([name, true]);
    expect([name, differing(frames[6] ?? [], frames[LOOP - 2] ?? []) >= 12]).toEqual([name, true]);
  }
});

test("each state is told from the others by more than its color", () => {
  for (const name of NAMES) {
    for (const [at, state] of STATES.entries()) {
      for (const other of STATES.slice(at + 1)) {
        const count = differing(spriteFrames(name, state)[0] ?? [], spriteFrames(name, other)[0] ?? []);
        expect([name, state, other, count >= 15]).toEqual([name, state, other, true]);
      }
    }
  }
});

test("every character keeps its feet on the last row, so a row of them stands level", () => {
  for (const name of NAMES) {
    for (const frame of STATES.flatMap((state) => spriteFrames(name, state))) {
      expect([name, frame[SIDE - 1]?.slice(5, 15).map((color) => color !== null)]).toEqual([name, [true, true, true, true, false, false, true, true, true, true]]);
    }
  }
});

test("a sprite's box holds a whole number of screen pixels to each of its own, and never less than the sprite", () => {
  expect(spriteBox(3, { width: 10, height: 20 })).toEqual({ columns: 5, rows: 3, scale: 2, width: 50, height: 60 });
  for (const width of [6, 7, 9, 10, 13, 20]) {
    for (const height of [12, 14, 17, 20, 26, 40]) {
      for (const rows of [3, 4]) {
        const box = spriteBox(rows, { width, height });
        const where = `${rows} rows of ${width}x${height}`;
        expect([where, Number.isInteger(box.scale), box.width, box.height]).toEqual([where, true, box.columns * width, rows * height]);
        expect([where, box.width >= SIDE * box.scale, box.height >= SIDE * box.scale]).toEqual([where, true, true]);
      }
    }
  }
});

test("a cell the terminal does not name, or names as zero, is taken as 20 by 40", () => {
  const unknown = { columns: 6, rows: 3, scale: 5, width: 120, height: 120 };
  expect(spriteBox(3, undefined)).toEqual(unknown);
  expect(spriteBox(3, { width: 0, height: 20 })).toEqual(unknown);
  expect(spriteBox(3, { width: 10, height: 0 })).toEqual(unknown);
});

test("a picture is the same string for the same frame and box, and frames wrap around the loop", () => {
  const box = spriteBox(3, undefined);
  const first = spritePng("executor", "working", 1, box);
  expect(first).toStartWith("iVBORw0KGgo");
  expect(spritePng("executor", "working", 1, { ...box })).toBe(first);
  expect(spritePng("executor", "working", 1 + LOOP, box)).toBe(first);
  expect(spritePng("executor", "working", 2, box)).not.toBe(first);
  expect(spritePng("executor", "done", 7, box)).toBe(spritePng("executor", "done", 0, box));
  expect(spritePng("executor", "working", 1, spriteBox(4, undefined))).not.toBe(first);
});
