import type { On, RenderSurface, ToolGroupCall, UserMessageTask } from "claude-code";
import { type Engine, expect } from "claude-code/testing";
import { test } from "./kit.ts";
import { drain, PLUGIN, usage, world, write } from "./world.ts";

const ENGINE_ROW = "engine row";
const TASK: UserMessageTask = { id: "a-1", status: "completed", toolUseId: "toolu_1", durationMs: 3_270 };

// The glyph tier is set, so the rows read the same whatever the shell running the tests exports.
async function engine($: Engine, on: On) {
  const w = world(on, {}, {}, { OMCA_GLYPHS: "unicode" });
  on("session.start", (_$, e) => ({ cwd: e.cwd }));
  on("agent.spawn", () => ({ model: "claude-sonnet-5-5", agentId: "a-1" }));
  on("turn.step", async function* (_$, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: "",
      toolUses: e.index === 0 ? [{ id: "toolu_r", name: "Read", input: { file_path: "/work/src/cart.ts" } }] : [],
      stopReason: e.index === 0 ? "tool_use" : "end_turn",
      usage: usage(9_000, 2_900),
    };
  });
  on("turn.complete", (_$, e) => ({ text: e.answer }));
  on("ui.render", ($, e) => {
    const { Text } = $.ui.resolve(e);
    return Text({ children: [ENGINE_ROW] });
  });
  await $.session.start({ cwd: "/work", surface: "terminal", isInteractive: true });
  return w;
}

type Found = { text: string; props: Record<string, unknown> };

// The engine's own row, and each row OMCA drew as one Text cut at its end, without the spans inside it.
const rowsOf = (found: readonly Found[]): string[] => found.filter(({ text, props }) => text === ENGINE_ROW || props["wrap"] === "truncate-end").map(({ text }) => text);

async function finishedAgent($: Engine, reason: "answer" | "error" = "answer") {
  await $.agent.spawn({
    tool_use_id: "toolu_1",
    prompt: "Review the rounding rule in the totals module.",
    description: "Review the rounding rule",
    subagentType: "oh-my-claudeagent:architect",
    provider: { plugin: PLUGIN, tier: "user" },
    parentModel: "claude-opus-5-5",
    background: true,
    fork: false,
  });
  for (const index of [0, 1]) await drain($.turn.step({ turnId: "t-a", index, model: "claude-sonnet-5-5", effort: "high", messageCount: 1, agentId: "a-1" }));
  await $.turn.complete({
    answer: "Rounding at the end is right; rounding each line would drift by a cent.\n\nDetails follow.",
    durationMs: 3_000,
    isAborted: false,
    turnId: "t-a",
    reason,
    agentId: "a-1",
  });
}

async function notice($: Engine, task: UserMessageTask, { surface = "terminal", isExpanded = false }: { surface?: RenderSurface; isExpanded?: boolean } = {}) {
  const mounted = await $.ui.mount({
    plugin: PLUGIN,
    surface,
    component: "UserMessage",
    requestId: "notice-1",
    props: { text: 'Agent "Review the rounding rule" finished', origin: { kind: "task-notification" }, isExpanded, task },
  });
  const rows = rowsOf(await mounted.findAll({ type: "Text" }));
  await mounted.unmount();
  return rows;
}

test("a finished agent's notice is redrawn: its mark, role and task with the facts flush right, then its reply", async ($, on) => {
  await engine($, on);
  await finishedAgent($);

  const [head, said] = await notice($, TASK);
  expect(head).toBe(`✓ architect  Review the rounding rule${" ".repeat(19)}3s · 1 call · 23.8k tok`);
  expect(said).toBe("  ⎿  Rounding at the end is right; rounding each line would drift by a cent.");
});

test("the engine's word for how the task ended wins: a failed task reads failed", async ($, on) => {
  await engine($, on);
  await finishedAgent($);

  const [head] = await notice($, { ...TASK, status: "failed" });
  expect(head).toStartWith("✗ architect  Review the rounding rule");
  expect(head).toEndWith("failed · 3s · 1 call · 23.8k tok");
});

test("the engine's row stands for ctrl+o, for another surface, for an agent OMCA did not record and for other messages", async ($, on) => {
  await engine($, on);
  await finishedAgent($);

  expect(await notice($, TASK, { isExpanded: true })).toEqual([ENGINE_ROW]);
  expect(await notice($, TASK, { surface: "desktop" })).toEqual([ENGINE_ROW]);
  expect(await notice($, { ...TASK, id: "a-unknown" })).toEqual([ENGINE_ROW]);
  const typed = await $.ui.mount({ plugin: PLUGIN, surface: "terminal", component: "UserMessage", requestId: "prompt-1", props: { text: "hello", origin: { kind: "composer" }, isExpanded: false } });
  expect(rowsOf(await typed.findAll({ type: "Text" }))).toEqual([ENGINE_ROW]);
  await typed.unmount();
});

const bash = (command: string, extra: Partial<ToolGroupCall> = {}): ToolGroupCall => ({
  tool_use_id: `toolu_${command}`,
  tool: "Bash",
  input: { command },
  isRunning: false,
  isErrored: false,
  isInterrupted: false,
  ...extra,
});

async function group($: Engine, calls: ToolGroupCall[], { surface = "terminal", isExpanded = false }: { surface?: RenderSurface; isExpanded?: boolean } = {}) {
  const mounted = await $.ui.mount({ plugin: PLUGIN, surface, component: "ToolGroup", requestId: "group-1", props: { calls, isActive: false, isExpanded } });
  const texts = rowsOf(await mounted.findAll({ type: "Text" }));
  await mounted.unmount();
  return texts;
}

test("a folded shell group gets one receipt row per verification run under the engine's line", async ($, on) => {
  await engine($, on);
  const calls = [
    bash("just test", { output: { stdout: "12 pass, 0 fail\n", stderr: "", interrupted: false, isImage: false } }),
    bash("ls src", { output: { stdout: "cart.ts\n", stderr: "", interrupted: false, isImage: false } }),
    bash("just lint", { isErrored: true, output: "Exit code 1\n1 problem (1 error)\nerror: recipe `lint` failed on line 6 with exit code 1" }),
  ];

  expect(await group($, calls)).toEqual([ENGINE_ROW, "  ⎿  ✓ just test · 12 pass, 0 fail", "  ⎿  ✗ just lint · exit 1 · 1 problem (1 error)"]);
});

test("a folded group holding the glyph test shows the line it printed, the glyphs as printed, under the engine's line", async ($, on) => {
  await engine($, on);
  const printed = "\uf05d \uf085 \uf06e \uf120";
  const test = bash('bun "${CLAUDE_PLUGIN_ROOT}/scripts/setup-statusline.ts" --glyph-test', { output: { stdout: `${printed}\n`, stderr: "", interrupted: false, isImage: false } });

  expect(await group($, [test])).toEqual([ENGINE_ROW, `  ⎿  glyph test ${printed}`]);
  expect(await group($, [test], { isExpanded: true })).toEqual([ENGINE_ROW]);
  expect(await group($, [bash('echo "--glyph-test"', { output: { stdout: `${printed}\n`, stderr: "", interrupted: false, isImage: false } })])).toEqual([ENGINE_ROW]);
});

test("an unfolded group, a group with no verification run, a running one and another surface keep the engine's drawing", async ($, on) => {
  await engine($, on);
  const passed = bash("just test", { output: { stdout: "12 pass\n", stderr: "", interrupted: false, isImage: false } });

  expect(await group($, [passed], { isExpanded: true })).toEqual([ENGINE_ROW]);
  expect(await group($, [bash("ls src")])).toEqual([ENGINE_ROW]);
  expect(await group($, [bash("just test", { isRunning: true })])).toEqual([ENGINE_ROW]);
  expect(await group($, [passed], { surface: "desktop" })).toEqual([ENGINE_ROW]);
});

async function launch($: Engine, props: Record<string, unknown>, surface: RenderSurface = "terminal") {
  const mounted = await $.ui.mount({
    plugin: PLUGIN,
    surface,
    component: "ToolUse",
    requestId: "toolu_1",
    props: { tool_use_id: "toolu_1", tool: "Agent", isRunning: false, isErrored: false, isInterrupted: false, ...props } as { tool_use_id: string; tool: string; input: unknown; isRunning: boolean; isErrored: boolean; isInterrupted: boolean },
  });
  const rows = rowsOf(await mounted.findAll({ type: "Text" }));
  await mounted.unmount();
  return rows;
}

const EXECUTOR = { subagent_type: "oh-my-claudeagent:executor", description: "Wire the order summary panel", prompt: "Wire it.", run_in_background: true };

test("an Agent call's own row names the agent and its task, with background flush right", async ($, on) => {
  await engine($, on);
  expect(await launch($, { input: EXECUTOR })).toEqual([`◆ executor  Wire the order summary panel${" ".repeat(29)}background`]);
});

test("a call that waits for its agent ends on its result mark", async ($, on) => {
  await engine($, on);
  const waited = { ...EXECUTOR, run_in_background: false };
  expect(await launch($, { input: waited, isRunning: true })).toEqual(["◆ executor  Wire the order summary panel"]);
  expect(await launch($, { input: waited, isErrored: true })).toEqual(["✗ executor  Wire the order summary panel"]);
});

test("ctrl+o, a call still streaming its input and another surface keep the engine's row", async ($, on) => {
  await engine($, on);
  expect(await launch($, { input: EXECUTOR, isExpanded: true })).toEqual([ENGINE_ROW]);
  expect(await launch($, { input: {} })).toEqual([ENGINE_ROW]);
  expect(await launch($, { input: EXECUTOR }, "desktop")).toEqual([ENGINE_ROW]);
});

const shot = (n: number): ToolGroupCall => ({
  tool_use_id: `toolu_read_${n}`,
  tool: "Read",
  input: { file_path: `shots/step-${n}.png` },
  isRunning: false,
  isErrored: false,
  isInterrupted: false,
  output: { type: "image", file: { base64: PNG, type: "image/png", originalSize: 2048, dimensions: { originalWidth: 1600, originalHeight: 400 } } },
});

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

async function groupDrawing($: Engine, calls: ToolGroupCall[]) {
  const mounted = await $.ui.mount({ plugin: PLUGIN, surface: "terminal", component: "ToolGroup", requestId: "group-images", props: { calls, isActive: false, isExpanded: false } });
  const rows = rowsOf(await mounted.findAll({ type: "Text" }));
  const images = (await mounted.findAll({ type: "Image" })).map(({ props }) => props);
  await mounted.unmount();
  return { rows, images };
}

test("a PNG a Read call returned is previewed under its group, at its aspect, with its name and size", async ($, on) => {
  await engine($, on);
  const { rows, images } = await groupDrawing($, [shot(1)]);
  expect(rows).toEqual([ENGINE_ROW, "  ⎿  step-1.png · 1600×400"]);
  expect(images).toEqual([{ key: "preview-toolu_read_1", source: { png: PNG }, columns: 72, rows: 9, alt: "shots/step-1.png" }]);
});

test("a terminal that reports its cell size gets a preview box shaped by that cell", async ($, on) => {
  on("state.get", { plugin: "engine", key: "cellPixels" } as never, () => ({ value: { value: { width: 10, height: 25 }, version: 1 } as never }));
  await engine($, on);
  const { images } = await groupDrawing($, [shot(1)]);
  expect(images).toEqual([{ key: "preview-toolu_read_1", source: { png: PNG }, columns: 72, rows: 7, alt: "shots/step-1.png" }]);
});

test("a client that refuses the cell size keeps the preview at a cell twice as tall as it is wide", async ($, on) => {
  on("state.get", { plugin: "engine", key: "cellPixels" } as never, () => ({ deny: "engine.cellPixels is not declared" }) as never);
  await engine($, on);
  const { images } = await groupDrawing($, [shot(1)]);
  expect(images).toEqual([{ key: "preview-toolu_read_1", source: { png: PNG }, columns: 72, rows: 9, alt: "shots/step-1.png" }]);
});

test("a terminal that draws only the alt, as tmux does, keeps the caption alone once the first preview's probe says so", async ($, on) => {
  const w = await engine($, on);
  w.blitDeny = "the Image draws its alt there";
  expect((await groupDrawing($, [shot(1)])).images).toHaveLength(1);
  await w.clock.advance(300);
  const after = await groupDrawing($, [shot(1)]);
  expect(after.images).toEqual([]);
  expect(after.rows).toEqual([ENGINE_ROW, "  ⎿  step-1.png · 1600×400"]);
});

test("a refusal that says nothing about the terminal leaves the next preview to ask again", async ($, on) => {
  const w = await engine($, on);
  w.blitDeny = 'no Image of its own is mounted under key "preview-toolu_read_1"';
  await groupDrawing($, [shot(1)]);
  await w.clock.advance(300);
  w.blitDeny = "the Image draws its alt there";
  expect((await groupDrawing($, [shot(2)])).images).toHaveLength(1);
  await w.clock.advance(300);
  expect((await groupDrawing($, [shot(3)])).images).toEqual([]);
});

test("a control character in a picture's path stays out of its alt", async ($, on) => {
  await engine($, on);
  const { images } = await groupDrawing($, [{ ...shot(1), input: { file_path: "shots/a\u001b[31mb.png" } }]);
  expect(images[0]?.["alt"]).toMatch(/^shots\/a\P{Cc}*b\.png$/u);
});

test("a terminal that draws bytes but only the alt for a file, as iTerm2 does, gives a large PNG its caption alone and keeps drawing small ones", async ($, on) => {
  const w = await engine($, on);
  w.blitDeny = (source) => (typeof source === "object" && source !== null && "file" in source ? "the Image draws its alt there" : undefined);
  const large: ToolGroupCall = {
    ...shot(9),
    input: { file_path: "/work/shots/full.png" },
    output: { type: "image", file: { base64: PNG + "A".repeat(3_000_000), type: "image/png", dimensions: { originalWidth: 1600, originalHeight: 400 } } },
  };
  expect((await groupDrawing($, [large])).images.map(({ source }) => source)).toEqual([{ file: "/work/shots/full.png", format: "png" }]);
  await w.clock.advance(300);
  const after = await groupDrawing($, [shot(1), large]);
  expect(after.images.map(({ source }) => source)).toEqual([{ png: PNG }]);
  expect(after.rows).toEqual([ENGINE_ROW, "  ⎿  step-1.png · 1600×400", "  ⎿  full.png · 1600×400"]);
  await w.clock.advance(300);
  expect((await groupDrawing($, [shot(1)])).images).toHaveLength(1);
});

// Valid base64 of about `bytes` decoded bytes that still opens as the PNG above.
const pngOf = (bytes: number): string => {
  const head = PNG.replace(/=+$/, "");
  const chars = Math.ceil((bytes * 4) / 3);
  return head + "A".repeat(chars + ((4 - ((head.length + chars) % 4)) % 4));
};

test("the previews in one group share 2 MiB of picture bytes, and one past that is drawn from its file", async ($, on) => {
  await engine($, on);
  const big = (n: number): ToolGroupCall => ({
    ...shot(n),
    input: { file_path: `/work/shots/big-${n}.png` },
    output: { type: "image", file: { base64: pngOf(1_200_000), type: "image/png", dimensions: { originalWidth: 1600, originalHeight: 400 } } },
  });
  const { images } = await groupDrawing($, [big(1), big(2), shot(3)]);
  expect(images.map(({ source }) => ("png" in (source as object) ? "png" : (source as { file: string }).file))).toEqual(["png", "/work/shots/big-2.png", "png"]);
});

test("a terminal inside tmux that holds pictures back says once how to let them through", async ($, on) => {
  const w = await engine($, on);
  w.blitDeny = "the Image draws its alt there: tmux holds images back";
  w.blitFix = "tmux-passthrough";
  await groupDrawing($, [shot(1)]);
  await w.clock.advance(300);
  await groupDrawing($, [{ ...shot(2), input: { file_path: "/work/shots/huge.png" }, output: { type: "image", file: { base64: PNG + "A".repeat(3_000_000), type: "image/png", dimensions: { originalWidth: 1600, originalHeight: 400 } } } }]);
  await w.clock.advance(300);
  expect(w.said.filter((line) => line.includes("allow-passthrough"))).toEqual([
    "OMCA's picture previews are held back by tmux. Turn on tmux's allow-passthrough and focus-events, then start a new session to see them.",
  ]);
});

test("past three reads in one group the rest keep their captions alone", async ($, on) => {
  await engine($, on);
  const { rows, images } = await groupDrawing($, [shot(1), shot(2), shot(3), shot(4)]);
  expect(images.map((image) => image["key"])).toEqual(["preview-toolu_read_1", "preview-toolu_read_2", "preview-toolu_read_3"]);
  expect(rows.slice(1)).toEqual(["  ⎿  step-1.png · 1600×400", "  ⎿  step-2.png · 1600×400", "  ⎿  step-3.png · 1600×400", "  ⎿  step-4.png · 1600×400"]);
});

test("pictures the terminal cannot draw take none of the three previews", async ($, on) => {
  await engine($, on);
  const jpeg = (n: number) => ({ ...shot(n), output: { type: "image", file: { base64: "/9j/4AAQSkZJRg", type: "image/jpeg", dimensions: { originalWidth: 1600, originalHeight: 400 } } } });
  const { rows, images } = await groupDrawing($, [jpeg(1), jpeg(2), jpeg(3), shot(4)]);
  expect(images.map((image) => image["key"])).toEqual(["preview-toolu_read_4"]);
  expect(rows).toHaveLength(5);
});

test("an image whose bytes are not a PNG keeps its caption, and the group's receipts still draw", async ($, on) => {
  await engine($, on);
  const broken = { ...shot(1), output: { type: "image", file: { base64: "iVBORw0KGgo=", type: "image/png", dimensions: { originalWidth: 4, originalHeight: 3 } } } };
  const passed = bash("just test", { output: { stdout: "12 pass\n", stderr: "", interrupted: false, isImage: false } });
  const { rows, images } = await groupDrawing($, [broken, passed]);
  expect(images).toEqual([]);
  expect(rows).toEqual([ENGINE_ROW, "  ⎿  ✓ just test · 12 pass", "  ⎿  step-1.png · 4×3"]);
});

type Run = { exitCode: number; stderr: string } | { deny: string };

// The viewer launch answers `run`; `shots/step-1.png` exists unless `isGone`. Returns every argv run.
async function pressed($: Engine, on: On, run: Run, { isGone = false, calls = [shot(1)] }: { isGone?: boolean; calls?: ToolGroupCall[] } = {}) {
  on("session.cwd", () => ({ value: "/work" }));
  const argvs: string[][] = [];
  on("process.run", (_$, e) => {
    if (e.argv[0] !== "git") argvs.push([...e.argv]);
    return "deny" in run ? { deny: run.deny } : { value: { exitCode: run.exitCode, stdout: "", stderr: run.stderr, isStdoutTruncated: false, isStderrTruncated: false } };
  });
  const w = await engine($, on);
  if (!isGone) write(w, "/work/shots/step-1.png", "png");
  const mounted = await $.ui.mount({ plugin: PLUGIN, surface: "terminal", component: "ToolGroup", requestId: "group-open", props: { calls, isActive: false, isExpanded: false } });
  return { w, argvs, mounted };
}

test("a preview's caption is a plain Button that names the file, underlined, when the Read had a path", async ($, on) => {
  const { mounted } = await pressed($, on, { exitCode: 0, stderr: "" });
  const button = await mounted.find({ type: "Button", key: "preview-open-0" });
  expect(button?.props["plain"]).toBe(true);
  expect(button?.text).toBe("  ⎿  step-1.png · 1600×400");
  expect((await mounted.findAll({ type: "Text", text: /^step-1\.png$/ })).map(({ props }) => props["underline"])).toEqual([true]);
  await mounted.unmount();
});

test("a preview whose Read had no path keeps a plain caption", async ($, on) => {
  const { mounted } = await pressed($, on, { exitCode: 0, stderr: "" }, { calls: [{ ...shot(1), input: {} }] });
  expect(await mounted.findAll({ type: "Button" })).toEqual([]);
  expect((await mounted.findAll({ type: "Text" })).map(({ props }) => props["underline"])).not.toContain(true);
  await mounted.unmount();
});

test("pressing the caption on linux runs xdg-open detached with the absolute path as an argument", async ($, on) => {
  const { w, argvs, mounted } = await pressed($, on, { exitCode: 0, stderr: "" });
  await mounted.press({ key: "preview-open-0" });
  expect(argvs).toEqual([["sh", "-c", 'xdg-open "$1" >/dev/null 2>&1 &', "omca-open", "/work/shots/step-1.png"]]);
  expect(w.toasts).toEqual([]);
  await mounted.unmount();
});

test("a viewer that fails to start shows a toast naming the file and the reason", async ($, on) => {
  const failed = await pressed($, on, { exitCode: 127, stderr: "sh: xdg-open: not found\n" });
  await failed.mounted.press({ key: "preview-open-0" });
  expect(failed.w.toasts).toEqual(["Cannot open step-1.png: sh: xdg-open: not found"]);
  await failed.mounted.unmount();
});

test("a rejected launch shows a toast naming the file and the reason", async ($, on) => {
  const { w, mounted } = await pressed($, on, { deny: "spawn sh ENOENT" });
  await mounted.press({ key: "preview-open-0" });
  expect(w.toasts).toEqual(["Cannot open step-1.png: spawn sh ENOENT"]);
  await mounted.unmount();
});

test("a file that is gone shows a toast and runs nothing", async ($, on) => {
  const { w, argvs, mounted } = await pressed($, on, { exitCode: 0, stderr: "" }, { isGone: true });
  await mounted.press({ key: "preview-open-0" });
  expect(argvs).toEqual([]);
  expect(w.toasts).toEqual(["step-1.png is no longer there"]);
  await mounted.unmount();
});
