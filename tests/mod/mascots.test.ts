import type { On, RenderElement } from "claude-code";
import { type Engine, expect } from "claude-code/testing";
import { framesOf, type MascotName, type MascotState, rasterCells, svgOf } from "../../src/core/mascots.ts";
import { LOOP, LOOP_MS, type SpriteBox, spriteBox, spritePng, spritePoses } from "../../src/core/sprites.ts";
import { test } from "./kit.ts";
import { childrenOf, type Node, nodeByKey, pane, run, type Size, textOf, usage, world, type World } from "./world.ts";

const DOCK_120: Size = { columns: 120, rows: 40, placement: "dock" };
const DOCK_SHORT: Size = { columns: 120, rows: 14, placement: "dock" };
// The box a lane's mascot takes and the agent page's, where the terminal names no cell size.
const BOX = spriteBox(3, undefined);
const PAGE_BOX = spriteBox(4, undefined);
const CELL = { width: 10, height: 20 };
// Long enough for the probe to have asked whether the terminal drew the picture.
const PROBE_MS = 300;

const spawnOf = (n: number, type: string, description: string) =>
  ({
    tool_use_id: `toolu_${n}`,
    prompt: description,
    description,
    subagentType: `oh-my-claudeagent:${type}`,
    provider: { plugin: "oh-my-claudeagent", tier: "user" },
    parentModel: "claude-opus-5-5",
    background: true,
    fork: false,
  }) as const;

function engine(on: On): void {
  let spawned = 0;
  on("agent.spawn", () => ({ model: "claude-sonnet-5-5", agentId: `a-${++spawned}` }));
  on("turn.complete", (_$, e) => ({ text: e.answer }));
}

const finish = ($: Engine, agentId: string, reason: "answer" | "error" = "answer") =>
  $.turn.complete({ answer: "Done.", durationMs: 1000, isAborted: false, turnId: `t-${agentId}`, reason, agentId, usage: usage(2000, 500) });

const listed = (...ids: string[]) => ids.map((id) => ({ id, description: "", type: "x", status: "running" as const }));

const png = (name: MascotName, state: MascotState, frame = 0, box: SpriteBox = BOX): string => spritePng(name, state, frame, box);

/** The block-character mini's cells at its own `frame`, half as many as the picture's. */
const cellsOf = (name: MascotName, state: MascotState, frame = 0): string => {
  const frames = framesOf(name, state, "mini");
  return rasterCells(frames[frame % frames.length] as never);
};

const mascotOf = (tree: RenderElement, id: string): Node | undefined => nodeByKey(tree, `mascot-${id}`);
const pngOf = (tree: RenderElement, id: string): unknown => (mascotOf(tree, id)?.props?.["source"] as { png?: string } | undefined)?.png;

const noPictures = (w: World): void => {
  w.blitDeny = "the Image draws its alt there";
};

const cellPixels = (on: On, read: () => { width: number; height: number } | undefined) =>
  on("state.get", { plugin: "engine", key: "cellPixels" } as never, () => ({ value: { value: read(), version: 1 } as never }));

type Running = { surface?: "terminal" | "desktop"; size?: Size; settings?: Record<string, unknown>; env?: Record<string, string>; isBlind?: boolean };

// The pane's reading tick, every 2 s, starts the timer once a drawing has laid a working mascot out.
async function running($: Engine, on: On, types: readonly string[], { surface = "terminal", size = DOCK_120, settings = {}, env = {}, isBlind = false }: Running = {}) {
  const w = world(on, {}, settings, env);
  w.surfaces = [surface];
  if (isBlind) noPictures(w);
  engine(on);
  await $.command.run(run(""));
  for (const [index, type] of types.entries()) await $.agent.spawn(spawnOf(index + 1, type, `Work for ${type}`));
  w.agents = listed(...types.map((_, index) => `a-${index + 1}`));
  const ui = await $.ui.mount(pane(surface, size));
  await ui.drawn();
  await w.clock.advance(2000);
  w.blits.length = 0;
  w.pictures.length = 0;
  return { w, ui };
}

test("each running lane leads with its picture beside its rows, sharp at whatever cell size the terminal names", async ($, on) => {
  let cell: typeof CELL | undefined;
  cellPixels(on, () => cell);
  // Reduced motion holds the loop at frame 0, so only the cell size changes what is drawn.
  const { w, ui } = await running($, on, ["explorer", "executor"], { settings: { prefersReducedMotion: true } });
  const lead = async () => {
    const tree = await ui.drawn();
    const [mascot, card] = childrenOf(nodeByKey(tree, "agent-a-1") as Node) as Node[];
    const picture = childrenOf(mascot as Node)[0] as Node;
    return { picture: [picture.type, picture.props?.["columns"], picture.props?.["rows"], picture.props?.["alt"]], card: card?.props?.["key"], pngs: [pngOf(tree, "a-1"), pngOf(tree, "a-2")] };
  };

  expect(await lead()).toEqual({ picture: ["Image", 6, 3, " "], card: "open-a-1", pngs: [png("explorer", "working"), png("executor", "working")] });

  cell = CELL;
  await w.clock.advance(2000);
  await ui.redraw();
  const known = spriteBox(3, CELL);
  expect(await lead()).toEqual({ picture: ["Image", 5, 3, " "], card: "open-a-1", pngs: [png("explorer", "working", 0, known), png("executor", "working", 0, known)] });
  await ui.unmount();
});

test("a terminal that draws only the alt, as tmux does, gets the 15 by 4 mini once the first picture's probe says so", async ($, on) => {
  const w = world(on, {});
  noPictures(w);
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "executor", "One"));
  w.agents = listed("a-1");
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  expect(mascotOf(await ui.drawn(), "a-1")?.type).toBe("Image");

  await w.clock.advance(PROBE_MS);
  await ui.redraw();

  const mini = mascotOf(await ui.drawn(), "a-1");
  expect([mini?.type, mini?.props?.["columns"], mini?.props?.["rows"], mini?.props?.["cells"]]).toEqual(["Raster", 15, 4, cellsOf("executor", "working")]);
  expect(w.pictures).toEqual([{ key: "mascot-a-1", png: png("executor", "working") }]);
  await ui.unmount();
});

test("a probe refused for another reason says nothing about the terminal, which keeps its pictures", async ($, on) => {
  const w = world(on, {});
  w.blitDeny = 'no Image of its own is mounted under key "mascot-a-1"';
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "executor", "One"));
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  await ui.drawn();

  await w.clock.advance(PROBE_MS);
  await ui.redraw();

  expect(mascotOf(await ui.drawn(), "a-1")?.type).toBe("Image");
  await ui.unmount();
});

const fork = (n: number, parentAgentId?: string) =>
  ({ ...spawnOf(n, "executor", `Fork ${n}`), subagentType: "fork", ...(parentAgentId === undefined ? {} : { parentAgentId }) }) as const;

async function forks($: Engine, on: On, spawns: readonly Parameters<Engine["agent"]["spawn"]>[0][], settings: Record<string, unknown> = {}, env: Record<string, string> = {}) {
  const w = world(on, {}, settings, env);
  engine(on);
  await $.command.run(run(""));
  for (const spawn of spawns) await $.agent.spawn(spawn);
  w.agents = listed(...spawns.map((_, index) => `a-${index + 1}`));
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  await ui.drawn();
  await w.clock.advance(2000);
  return ui;
}

test("a fork of the main thread wears the main agent's mascot", async ($, on) => {
  const ui = await forks($, on, [fork(1)], { agent: "oh-my-claudeagent:orchestrator" });
  expect(pngOf(await ui.drawn(), "a-1")).toBe(png("orchestrator", "working"));
  await ui.unmount();
});

test("a fork of a subagent, and a fork of that fork, wear the subagent's mascot", async ($, on) => {
  const ui = await forks($, on, [spawnOf(1, "executor", "Port the parser"), fork(2, "a-1"), fork(3, "a-2")], { agent: "oh-my-claudeagent:orchestrator" });
  const tree = await ui.drawn();
  expect([pngOf(tree, "a-2"), pngOf(tree, "a-3")]).toEqual([png("executor", "working"), png("executor", "working")]);
  await ui.unmount();
});

test("a fork of a main thread with no agent set draws no mascot and leads with the fork icon", async ($, on) => {
  const ui = await forks($, on, [fork(1)], {}, { OMCA_GLYPHS: "nerd" });
  const tree = await ui.drawn();
  const [gutter] = childrenOf(nodeByKey(tree, "agent-a-1") as Node) as Node[];
  expect(mascotOf(tree, "a-1")).toBeUndefined();
  expect(textOf(gutter)).toBe("\u{f126}");
  await ui.unmount();
});

test("a working picture's frames are blitted every LOOP_MS, one for each lane, wrapping after the loop", async ($, on) => {
  const { w, ui } = await running($, on, ["executor", "explorer"]);

  for (let frame = 1; frame <= LOOP + 2; frame++) {
    await w.clock.advance(LOOP_MS);
    expect(w.pictures.slice(-2)).toEqual([
      { key: "mascot-a-1", png: png("executor", "working", frame) },
      { key: "mascot-a-2", png: png("explorer", "working", frame) },
    ]);
  }
  expect(w.blits).toHaveLength(2 * (LOOP + 2));
  await ui.unmount();
});

test("the mini's frames are blitted at half the picture's rate, at 15 by 4", async ($, on) => {
  const { w, ui } = await running($, on, ["executor"], { isBlind: true });

  for (let frame = 1; frame <= 5; frame++) {
    await w.clock.advance(LOOP_MS);
    expect(w.blits.at(-1)).toEqual({ requestId: "omca", key: "mascot-a-1", cells: cellsOf("executor", "working", Math.floor(frame / 2)), columns: 15, rows: 4 });
  }
  expect(w.blits).toHaveLength(5);
  await ui.unmount();
});

test("a redraw in the middle of the loop draws the frame the blits are at, not frame 0", async ($, on) => {
  const { w, ui } = await running($, on, ["executor"]);

  await w.clock.advance(LOOP_MS * 5);
  await ui.redraw();

  expect(pngOf(await ui.drawn(), "a-1")).toBe(png("executor", "working", 5));
  await ui.unmount();
});

test("the timer stops when the wave ends, and the wave's mascots rest on their done and failed pictures", async ($, on) => {
  const { w, ui } = await running($, on, ["executor", "explorer"]);
  await w.clock.advance(LOOP_MS * 2);

  await finish($, "a-1");
  await finish($, "a-2", "error");
  await w.clock.advance(LOOP_MS * 2);
  const after = w.blits.length;
  await w.clock.advance(10_000);
  await ui.redraw();

  expect(w.blits).toHaveLength(after);
  const tree = await ui.drawn();
  expect([pngOf(tree, "a-1"), pngOf(tree, "a-2")]).toEqual([png("executor", "done"), png("explorer", "failed")]);
  await ui.unmount();
});

test("when the last working mascot stops, the timer redraws the pane once so the still picture is the last one", async ($, on) => {
  const { w, ui } = await running($, on, ["executor"]);
  await w.clock.advance(LOOP_MS * 2);

  await finish($, "a-1");
  const before = w.invalidations;
  await w.clock.advance(LOOP_MS);

  expect(w.invalidations).toBe(before + 1);
  await ui.unmount();
});

test("the latest wave's finished agents keep still done and failed pictures, with no timer", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "executor", "One"));
  await $.agent.spawn(spawnOf(2, "explorer", "Two"));
  await finish($, "a-1");
  await finish($, "a-2", "error");
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  const tree = await ui.drawn();
  await w.clock.advance(10_000);

  expect([pngOf(tree, "a-1"), pngOf(tree, "a-2")]).toEqual([png("executor", "done"), png("explorer", "failed")]);
  // The one blit is the probe's.
  expect(w.pictures).toHaveLength(1);
  await ui.unmount();
});

test("a new wave sends the last wave's finished agents to one-line rows without their mascots", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "explorer", "Earlier"));
  await finish($, "a-1");
  await w.clock.advance(5_000);
  await $.agent.spawn(spawnOf(2, "executor", "Now"));
  w.agents = listed("a-2");
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  const tree = await ui.drawn();
  expect(mascotOf(tree, "a-1")).toBeUndefined();
  expect(pngOf(tree, "a-2")).toBe(png("executor", "working"));
  await ui.unmount();
});

test("an idle teammate's lane draws its mascot dozing, with no timer", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn({ ...spawnOf(1, "executor", "Teammate work"), isTeammate: true });
  await finish($, "a-1");
  w.agents = [{ id: "a-1", description: "", type: "x", status: "idle" }];
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  await w.clock.advance(10_000);
  await ui.redraw();

  expect(pngOf(await ui.drawn(), "a-1")).toBe(png("executor", "idle"));
  expect(w.pictures).toHaveLength(1);
  await ui.unmount();
});

test("a tab with no agents draws the orchestrator asleep and starts no timer", async ($, on) => {
  const w = world(on, {});
  await $.command.run(run(""));
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  await w.clock.advance(10_000);

  expect(pngOf(await ui.drawn(), "empty")).toBe(png("orchestrator", "idle"));
  expect(w.pictures).toHaveLength(1);
  await ui.unmount();
});

test("a session that shows the pane on desktop only starts no timer, and its mascot is a 72 pixel still Svg", async ($, on) => {
  const { w, ui } = await running($, on, ["executor"], { surface: "desktop" });

  await w.clock.advance(10_000);

  expect(w.blits).toEqual([]);
  const svg = await ui.find({ type: "Svg" });
  expect([svg?.props["width"], svg?.props["height"], svg?.props["alt"]]).toEqual([72, 72, "executor working"]);
  expect(await ui.find({ type: "Image" })).toBeUndefined();
  await ui.unmount();
});

test("the timer stops when the surfaces lose the terminal", async ($, on) => {
  const { w, ui } = await running($, on, ["executor"]);
  await w.clock.advance(LOOP_MS * 2);
  expect(w.blits.length).toBeGreaterThan(0);

  w.surfaces = ["desktop"];
  await w.clock.advance(LOOP_MS * 2);
  const after = w.blits.length;
  await w.clock.advance(10_000);

  expect(w.blits).toHaveLength(after);
  await ui.unmount();
});

test("a lane the wheel scrolls out of view loses its mascot and its blits", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  for (let n = 1; n <= 5; n++) await $.agent.spawn(spawnOf(n, "explorer", `Old work ${n}`));
  for (let n = 1; n <= 5; n++) await finish($, `a-${n}`);
  await w.clock.advance(5000);
  await $.agent.spawn(spawnOf(6, "executor", "New work"));
  w.agents = listed("a-6");
  const ui = await $.ui.mount(pane("terminal", DOCK_SHORT));
  await ui.drawn();
  await w.clock.advance(2000 + LOOP_MS * 2);
  expect(mascotOf(await ui.drawn(), "a-6")).toBeDefined();
  expect(w.blits.map((blit) => blit.key)).toContain("mascot-a-6");

  await $.ui.scroll({ component: "Pane", requestId: "omca", offset: 0, origin: { kind: "person" }, pointer: { column: 4, row: 4 }, by: 1, bodyRows: 10, contentRows: 11 });
  expect(mascotOf(await ui.drawn(), "a-6")).toBeUndefined();
  await w.clock.advance(LOOP_MS * 2);
  w.blits.length = 0;
  await w.clock.advance(LOOP_MS * 4);
  expect(w.blits).toEqual([]);
  await ui.unmount();
});

test("a body too short for every lane's rows draws two rows each, with no mascot and no blits", async ($, on) => {
  const { w, ui } = await running($, on, ["executor", "explorer", "architect"], { size: DOCK_SHORT });

  await w.clock.advance(LOOP_MS * 5);

  expect(await ui.find({ type: "Image" })).toBeUndefined();
  expect(await ui.find({ key: "open-a-1" })).toBeDefined();
  expect(w.blits).toEqual([]);
  await ui.unmount();
});

test("the agent page's header draws its agent's mascot in a box a row taller, and the timer animates it while the agent works", async ($, on) => {
  const { w, ui } = await running($, on, ["executor"]);
  await ui.press({ key: "open-a-1" });
  await w.clock.advance(1000);
  w.pictures.length = 0;

  await w.clock.advance(LOOP_MS * 4);

  const header = nodeByKey(await ui.drawn(), "page-header") as Node;
  const picture = childrenOf(childrenOf(header)[0] as Node)[0] as Node;
  expect([picture.type, picture.props?.["columns"], picture.props?.["rows"]]).toEqual(["Image", PAGE_BOX.columns, 4]);
  await ui.redraw();
  expect(w.pictures).toHaveLength(4);
  expect(pngOf(await ui.drawn(), "a-1")).toBe(w.pictures.at(-1)?.png);
  const frames = Array.from({ length: LOOP }, (_, frame) => png("executor", "working", frame, PAGE_BOX));
  expect(w.pictures.every((blit) => frames.includes(blit.png))).toBe(true);
  await ui.unmount();
});

test("a body too short for the mascot and the page below it draws the page header without one", async ($, on) => {
  const { w, ui } = await running($, on, ["executor"], { size: DOCK_SHORT });
  await ui.press({ key: "open-a-1" });
  await w.clock.advance(LOOP_MS * 3);

  expect(nodeByKey(await ui.drawn(), "page-header")).toBeUndefined();
  expect(await ui.find({ type: "Image" })).toBeUndefined();
  expect(w.blits).toEqual([]);
  await ui.unmount();
});

test("leaving the Agents tab stops the blits, and coming back starts them again", async ($, on) => {
  const { w, ui } = await running($, on, ["executor"]);
  await w.clock.advance(LOOP_MS * 2);
  expect(w.blits.length).toBeGreaterThan(0);

  await ui.press({ key: "2" });
  await w.clock.advance(LOOP_MS * 2);
  const away = w.blits.length;
  await w.clock.advance(5000);
  expect(w.blits).toHaveLength(away);

  await ui.press({ key: "1" });
  await ui.drawn();
  await w.clock.advance(2000 + LOOP_MS * 2);
  expect(w.blits.length).toBeGreaterThan(away);
  await ui.unmount();
});

test("with prefersReducedMotion on, a working mascot starts no timer, blits nothing and draws frame 0", async ($, on) => {
  const { w, ui } = await running($, on, ["executor"], { settings: { prefersReducedMotion: true } });

  await w.clock.advance(LOOP_MS * 10);
  await ui.redraw();

  expect(w.blits).toEqual([]);
  expect(pngOf(await ui.drawn(), "a-1")).toBe(png("executor", "working"));
  await ui.unmount();
});

test("with prefersReducedMotion on, a working mascot is a still Svg that is not interactive", async ($, on) => {
  const { ui } = await running($, on, ["executor"], { surface: "desktop", settings: { prefersReducedMotion: true } });

  const svg = await ui.find({ type: "Svg" });
  expect(svg?.props["isInteractive"]).toBeUndefined();
  expect(svg?.props["source"]).toBe(svgOf(spritePoses("executor", "working"), LOOP_MS, true));
  await ui.unmount();
});

test("with prefersReducedMotion false or absent, the timer runs", async ($, on) => {
  const { w, ui } = await running($, on, ["executor"], { settings: { prefersReducedMotion: false } });
  await w.clock.advance(LOOP_MS * 3);
  expect(w.blits.length).toBeGreaterThan(0);
  await ui.unmount();
});

test("a screen reader gets no mascot and no blits", async ($, on) => {
  on("session.info", () => ({ value: { transcriptPath: "", isScreenReader: true } as never }));
  const { w, ui } = await running($, on, ["executor"]);

  await w.clock.advance(LOOP_MS * 5);

  expect(mascotOf(await ui.drawn(), "a-1")).toBeUndefined();
  expect(w.blits).toEqual([]);
  await ui.unmount();
});

test("the ASCII tier draws no mascot and blits nothing", async ($, on) => {
  const { w, ui } = await running($, on, ["executor"], { env: { OMCA_GLYPHS: "ascii" } });

  await w.clock.advance(LOOP_MS * 5);

  expect(mascotOf(await ui.drawn(), "a-1")).toBeUndefined();
  expect(w.blits).toEqual([]);
  await ui.unmount();
});

test("an idle session stops the blits, and busy starts them again", async ($, on) => {
  on("session.state", (_$, e) => ({ status: e.status }));
  const { w, ui } = await running($, on, ["executor"]);
  await w.clock.advance(LOOP_MS * 2);
  expect(w.blits.length).toBeGreaterThan(0);

  await $.session.state({ status: "idle" });
  await w.clock.advance(LOOP_MS);
  const idle = w.blits.length;
  await w.clock.advance(5000);
  expect(w.blits).toHaveLength(idle);

  await $.session.state({ status: "busy" });
  await w.clock.advance(2000 + LOOP_MS * 3);
  expect(w.blits.length).toBeGreaterThan(idle);
  await ui.unmount();
});

test("a pane opened while the session is idle blits nothing", async ($, on) => {
  on("session.info", () => ({ value: { transcriptPath: "", state: { status: "idle" } } as never }));
  const { w, ui } = await running($, on, ["executor"]);

  await w.clock.advance(5000);

  expect(w.blits).toEqual([]);
  await ui.unmount();
});

test("a pane opened while the window is blurred blits nothing", async ($, on) => {
  on("state.get", { plugin: "engine", key: "focus" } as never, () => ({ value: { value: "blurred", version: 1 } as never }));
  const { w, ui } = await running($, on, ["executor"]);

  await w.clock.advance(5000);

  expect(w.blits).toEqual([]);
  await ui.unmount();
});

test("an unknown window focus and a session with no state keep the blits", async ($, on) => {
  on("state.get", { plugin: "engine", key: "focus" } as never, () => ({ value: { value: "unknown", version: 1 } as never }));
  on("session.info", () => ({ value: { transcriptPath: "" } as never }));
  const { w, ui } = await running($, on, ["executor"]);

  await w.clock.advance(LOOP_MS * 3);

  expect(w.blits.length).toBeGreaterThan(0);
  await ui.unmount();
});
