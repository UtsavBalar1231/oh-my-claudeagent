import { expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { pngOf } from "./png.ts";

const R = 0xff0000;
const G = 0x00ff00;

type Decoded = { width: number; height: number; at: (x: number, y: number) => number | null };

/** Reads the palette PNGs `pngOf` writes with zlib's own inflate, undoing the two filters it uses. */
function decode(base64: string): Decoded {
  const bytes = Buffer.from(base64, "base64");
  const parts = new Map<string, Buffer>();
  for (let at = 8; at < bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    const body = bytes.subarray(at + 4, at + 8 + length);
    expect(bytes.readUInt32BE(at + 8 + length)).toBe(Bun.hash.crc32(body));
    parts.set(body.subarray(0, 4).toString("latin1"), body.subarray(4));
    at += 12 + length;
  }
  const [head, palette, data] = ["IHDR", "PLTE", "IDAT"].map((name) => parts.get(name) ?? Buffer.alloc(0)) as [Buffer, Buffer, Buffer];
  const [width, height] = [head.readUInt32BE(0), head.readUInt32BE(4)];
  const raw = inflateSync(data);
  expect(raw.length).toBe((width + 1) * height);
  const rows: number[][] = [];
  for (let y = 0; y < height; y += 1) {
    const line = [...raw.subarray(y * (width + 1), (y + 1) * (width + 1))];
    const filter = line.shift();
    rows.push(filter === 2 ? line.map((value, x) => value + (rows[y - 1]?.[x] ?? 0)) : line);
  }
  return {
    width,
    height,
    at: (x, y) => {
      const index = rows[y]?.[x] ?? 0;
      return index === 0 ? null : palette.readUIntBE(index * 3, 3);
    },
  };
}

test("each pixel becomes a square of scale by scale, centered on a transparent canvas", () => {
  const image = decode(pngOf([[R, null], [G, R]], 3, 10, 9));
  expect([image.width, image.height]).toEqual([10, 9]);
  const drawn = Array.from({ length: 9 }, (_, y) => Array.from({ length: 10 }, (_, x) => ({ [R]: "R", [G]: "G" })[image.at(x, y) ?? -1] ?? ".").join(""));
  expect(drawn).toEqual([
    "..........",
    "..RRR.....",
    "..RRR.....",
    "..RRR.....",
    "..GGGRRR..",
    "..GGGRRR..",
    "..GGGRRR..",
    "..........",
    "..........",
  ]);
});

test("runs of every length decode to what went in", () => {
  for (const width of [1, 2, 3, 4, 10, 11, 12, 130, 131, 257, 258, 259, 260, 517, 600]) {
    const image = decode(pngOf([[R]], width, width + 3, width));
    const across = Array.from({ length: width + 3 }, (_, x) => image.at(x, 0));
    expect(across).toEqual([null, ...Array<number>(width).fill(R), null, null]);
  }
});

test("a scaled sprite costs about a byte a run, not a byte a pixel", () => {
  const checks = Array.from({ length: 24 }, (_, y) => Array.from({ length: 24 }, (_, x) => ((x + y) % 2 === 0 ? R : G)));
  expect(pngOf(checks, 6, 154, 150).length).toBeLessThan(5_000);
});
