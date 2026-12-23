export type Rgb = number;
export type Pixels = readonly (readonly (Rgb | null)[])[];

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

const crcOf = (bytes: readonly number[]): number => (bytes.reduce((c, byte) => (CRC[(c ^ byte) & 255] ?? 0) ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;

function adlerOf(bytes: readonly number[]): number {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65_521;
    b = (b + a) % 65_521;
  }
  return ((b << 16) | a) >>> 0;
}

const u32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function chunk(name: string, data: readonly number[]): number[] {
  const body = [...[...name].map((char) => char.charCodeAt(0)), ...data];
  return [...u32(data.length), ...body, ...u32(crcOf(body))];
}

// Deflate's length codes 257 to 285: the shortest run each covers and the extra bits that say how much longer.
const LENGTHS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const MIN_RUN = 3;
const MAX_RUN = 258;
const END = 256;

/** One zlib stream of fixed-Huffman deflate whose only matches repeat the byte before, which is all a flat-colored picture holds. */
function zlib(bytes: readonly number[]): number[] {
  const out = [0x78, 0x01];
  let held = 0;
  let count = 0;
  const bits = (value: number, length: number) => {
    for (let at = 0; at < length; at += 1) {
      held |= ((value >> at) & 1) << count;
      count += 1;
      if (count === 8) {
        out.push(held);
        held = 0;
        count = 0;
      }
    }
  };
  // A Huffman code goes in from its high bit, everything else from the low one.
  const code = (value: number, length: number) => {
    for (let at = length - 1; at >= 0; at -= 1) bits((value >> at) & 1, 1);
  };
  const symbol = (n: number) => {
    if (n < 144) code(0x30 + n, 8);
    else if (n < 256) code(0x190 + n - 144, 9);
    else if (n < 280) code(n - 256, 7);
    else code(0xc0 + n - 280, 8);
  };
  bits(1, 1);
  bits(1, 2);
  for (let at = 0; at < bytes.length; ) {
    const byte = bytes[at] ?? 0;
    symbol(byte);
    at += 1;
    let run = 0;
    while (run < MAX_RUN && bytes[at + run] === byte) run += 1;
    if (run < MIN_RUN) continue;
    const index = LENGTHS.findLastIndex((length) => length <= run);
    symbol(END + 1 + index);
    bits(run - (LENGTHS[index] ?? 0), EXTRA[index] ?? 0);
    code(0, 5);
    at += run;
  }
  symbol(END);
  if (count > 0) out.push(held);
  return [...out, ...u32(adlerOf(bytes))];
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const FILTER_NONE = 0;
const FILTER_UP = 2;

/**
 * The pixels as a base64 PNG of `width` by `height`, each pixel `scale` screen pixels a side and the picture
 * centered on a transparent canvas, so a terminal that draws it one to one keeps every edge sharp.
 */
export function pngOf(pixels: Pixels, scale: number, width: number, height: number): string {
  const palette = new Map<Rgb | null, number>([[null, 0]]);
  for (const row of pixels) for (const color of row) if (!palette.has(color)) palette.set(color, palette.size);
  const left = Math.floor((width - (pixels[0]?.length ?? 0) * scale) / 2);
  const top = Math.floor((height - pixels.length * scale) / 2);
  const data: number[] = [];
  const rowAt = (y: number) => (y < top ? -1 : Math.min(pixels.length, Math.floor((y - top) / scale)));
  for (let y = 0; y < height; y += 1) {
    if (y > 0 && rowAt(y) === rowAt(y - 1)) {
      data.push(FILTER_UP, ...Array<number>(width).fill(0));
      continue;
    }
    const row = pixels[rowAt(y)] ?? [];
    data.push(FILTER_NONE);
    for (let x = 0; x < width; x += 1) data.push(palette.get(x < left ? null : (row[Math.floor((x - left) / scale)] ?? null)) ?? 0);
  }
  const colors = [...palette.keys()].flatMap((color) => u32(color ?? 0).slice(1));
  const bytes = [
    ...SIGNATURE,
    ...chunk("IHDR", [...u32(width), ...u32(height), 8, 3, 0, 0, 0]),
    ...chunk("PLTE", colors),
    ...chunk("tRNS", [0]),
    ...chunk("IDAT", zlib(data)),
    ...chunk("IEND", []),
  ];
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
