#!/usr/bin/env bun
// Draws the ten mascots at work as one animated picture for the README, from the same frames the pane
// draws. Usage: bun scripts/docs/characters.ts [<out.webp>]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type MascotName, MASCOTS } from "../../src/core/mascots.ts";
import { type Pixels, pngOf } from "../../src/core/png.ts";
import { LOOP, LOOP_MS, SIDE, spriteFrames } from "../../src/core/sprites.ts";
import { REPO } from "../qa/lib.ts";

const COLUMNS = 5;
const GAP = 6;
const SCALE = 5;

const NAMES = Object.keys(MASCOTS) as MascotName[];
const cell = SIDE + GAP;
const width = COLUMNS * cell;
const height = Math.ceil(NAMES.length / COLUMNS) * cell;

/** One frame of all of them, set out in rows. */
export function sheet(frame: number): Pixels {
  const drawn = NAMES.map((name) => spriteFrames(name, "working")[frame] ?? []);
  return Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => drawn[Math.floor(y / cell) * COLUMNS + Math.floor(x / cell)]?.[y % cell]?.[x % cell] ?? null));
}

if (import.meta.main) {
  const out = process.argv[2] ?? join(REPO, ".github", "assets", "mascots.webp");
  const scratch = mkdtempSync(join(tmpdir(), "omca-characters-"));
  try {
    const frames = await Promise.all(
      Array.from({ length: LOOP }, async (_, frame) => {
        const path = join(scratch, `${String(frame).padStart(2, "0")}.png`);
        await Bun.write(path, Buffer.from(pngOf(sheet(frame), SCALE, width * SCALE, height * SCALE), "base64"));
        return path;
      }),
    );
    const { exitCode, stderr } = Bun.spawnSync(["magick", "-dispose", "Background", "-delay", `${LOOP_MS}x1000`, ...frames, "-loop", "0", "-define", "webp:lossless=true", out]);
    if (exitCode !== 0) throw new Error(`magick: ${stderr.toString()}`);
    console.log(out);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
