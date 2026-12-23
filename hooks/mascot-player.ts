import type { Timer } from "claude-code";
import { lookOf } from "../src/core/agent-type.ts";
import type { Lane } from "../src/core/mission.ts";
import { framesOf, type MascotName, type MascotState, mascotOf, rasterCells } from "../src/core/mascots.ts";
import { LOOP_MS, spriteBox, spritePng } from "../src/core/sprites.ts";
import { type Host, reason } from "./host.ts";
import { isPaused, PANE } from "./pane.ts";
import { drawsPictures, probePictures } from "./pictures.ts";
import { boxSize, isRemote, type Kit, type MascotBox, miniFrame } from "./ui.ts";

let timer: Timer | undefined;
let isBlitting = false;
let isStill = false;
let counter = 0;
// One cell in pixels as the terminal last said it, read where the timer starts and never in a render.
let cell: { width: number; height: number } | undefined;
// The agents whose mascots the latest drawing laid out, in the box it drew each, so the timer blits only those.
let drawn: ReadonlyMap<string, MascotBox> = new Map();

/** Where a mascot `rows` tall goes: a picture until the terminal is known to draw none. */
export const boxOf = (rows: number): MascotBox => (drawsPictures({ png: "" }) === false ? "blocks" : spriteBox(rows, cell));

/** The frame every working mascot is at: a drawing made now lands where the blits are. */
export const frame = (): number => counter;

export const still = (): boolean => isStill;

export const keyOf = (id: string): string => `mascot-${id}`;

export function stateOf({ endedAt, status }: Pick<Lane, "endedAt" | "status">): MascotState {
  if (endedAt === null) return status === "running" ? "working" : "idle";
  return status === "answer" ? "done" : "failed";
}

/** Notes the mascots a terminal drawing laid out; a remote surface moves its own, and mounts nothing to blit. */
export function show(host: Host, kit: Kit, shown: readonly { id: string; type: string; state: MascotState; box: MascotBox }[]): void {
  if (isRemote(kit)) return;
  drawn = new Map(shown.map(({ id, box }) => [id, box]));
  for (const { id, type, state, box } of shown) {
    const name = mascotOf(type);
    if (name === undefined || box === "blocks") continue;
    probePictures(host, PANE, keyOf(id), { png: spritePng(name, state, state === "working" ? counter : 0, box) });
    break;
  }
}

async function working(host: Host): Promise<{ id: string; name: MascotName; box: MascotBox }[]> {
  const [pane, agents, surfaces] = await Promise.all([host.state.pane.get(), host.state.agents.get(), host.session.surfaces()]);
  if (pane.value?.tab !== "agents" || !surfaces.includes("terminal")) return [];
  return Object.entries(agents.value ?? {}).flatMap(([id, row]) => {
    const name = mascotOf(lookOf(row));
    const box = drawn.get(id);
    return name === undefined || box === undefined || stateOf(row) !== "working" ? [] : [{ id, name, box }];
  });
}

async function advance(host: Host): Promise<void> {
  const shown = await working(host);
  if (shown.length === 0) {
    stop();
    // A state write may have drawn the still frame just before this tick's blit landed; one more
    // drawing makes the still frame the last one.
    host.ui.invalidate();
    return;
  }
  counter += 1;
  await Promise.all(
    shown.map(({ id, name, box }) => {
      const target = { requestId: PANE, key: keyOf(id) };
      if (box !== "blocks") return host.ui.blit({ ...target, source: { png: spritePng(name, "working", counter, box) } });
      const frames = framesOf(name, "working", "mini");
      const next = frames[miniFrame(counter) % frames.length];
      return next === undefined ? undefined : host.ui.blit({ ...target, ...boxSize(box), cells: rasterCells(next) });
    }),
  );
}

/** Reads one cell's size, and draws again when it changed: a character drawn for another size is not sharp. */
export async function measure(host: Host): Promise<void> {
  try {
    const { value } = await host.engine.cellPixels();
    if (value?.width === cell?.width && value?.height === cell?.height) return;
    cell = value;
    host.ui.invalidate();
  } catch (error) {
    host.log(`omca mascots could not read the terminal's cell size: ${reason(error)}`);
  }
}

/** Starts the timer when a shown agent works on a terminal; a blit the engine denies is a mascot that is not mounted. The setting is read here, never in a render. */
export async function ensure(host: Host): Promise<void> {
  const wasStill = isStill;
  try {
    isStill = (await host.settings.read())["prefersReducedMotion"] === true;
  } catch (error) {
    host.log(`omca mascots could not read prefersReducedMotion: ${reason(error)}`);
  }
  await measure(host);
  if (isStill !== wasStill) host.ui.invalidate();
  if (isStill || isPaused()) {
    stop();
    return;
  }
  if (timer !== undefined || (await working(host)).length === 0) return;
  timer ??= host.clock.every(LOOP_MS, async () => {
    if (isBlitting) return;
    isBlitting = true;
    try {
      await advance(host);
    } catch (error) {
      host.log(`omca mascots could not blit: ${reason(error)}`);
    } finally {
      isBlitting = false;
    }
  });
}

export function stop(): void {
  timer?.cancel();
  timer = undefined;
  counter = 0;
  drawn = new Map();
}
