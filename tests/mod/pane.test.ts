import type { On } from "claude-code";
import { type Engine, expect, type Plugin } from "claude-code/testing";
import { displayWidth, usableColumns } from "../../src/core/ui-kit.ts";
import { test } from "./kit.ts";
import {
  bodyColumns,
  cellsAcross,
  childrenOf,
  drain,
  focusRequests,
  isAscii,
  isNode,
  LEDGER,
  type Node,
  nodeByKey,
  pane,
  resettableState,
  ROOT,
  rows,
  run,
  SESSION,
  SIZES,
  type Size,
  textOf,
  topRows,
  usage,
  world,
  type World,
  write,
} from "./world.ts";

const NOTES = `${ROOT}/.omca/notepads/sample/learnings.md`;

const ENTRIES = [
  ["build", "bun run build", 0, "2026-10-02T09:00:00Z"],
  ["lint", "just lint", 0, "2026-10-02T09:30:00Z"],
  ["test", "just test-mod", 1, "2026-10-02T10:00:00Z"],
  ["test", "just test-mod", 0, "2026-10-02T10:20:00Z"],
  ["final_verification", "just ci", 0, "2026-10-02T11:45:00Z"],
] as const;

const ledger = (entries: readonly (readonly [string, string, number, string])[]) =>
  JSON.stringify({
    entries: entries.map(([type, command, exit, timestamp]) => ({
      type,
      command,
      exit_code: exit,
      output_snippet: "ok",
      timestamp,
      verified_by: "executor",
    })),
  });

const FILES = {
  [LEDGER]: ledger(ENTRIES),
  [NOTES]: "- The ledger rotates at 1,000 entries.\n- Session ids come from the payload.",
};

const WIDE_BAR = "1 Agents   2 Tasks   3 Evidence   4 Notes   5 Stats   6 Doctor";
const BARE_BAR = "Agents  Tasks  Evidence  Notes  Stats  Doctor";

const DOCK_120: Size = { columns: 120, rows: 40, placement: "dock" };
// The pane leaves three columns for the engine's close mark and one for its gutter.
const widthOf = (size: Size) => usableColumns(bodyColumns(size)) - 1;

const taskFile = (id: string, status: string) =>
  [`/home/u/.claude/tasks/${SESSION}/${id}.json`, JSON.stringify({ id, subject: `Task ${id}`, description: "", activeForm: "", status, blocks: [], blockedBy: [], metadata: { run: "parser" } })] as const;

/** The tab bar as the terminal spaces it: each card's focus bar takes one of the cells between its tabs. */
function barOf(tree: unknown): string {
  const bar = nodeByKey(tree, "tabs-0") as Node;
  return childrenOf(bar).map(textOf).join(" ".repeat(Number(bar.props?.["columnGap"]) + 1));
}

/** The cells an element reaches from the column its row starts at, a Box held to its width or past it by what it holds. */
function reach(element: unknown): number {
  if (!isNode(element)) return cellsAcross(element);
  const props = element.props ?? {};
  const children = childrenOf(element);
  if (element.type === "Image" || element.type === "Raster") return Number(props["columns"]);
  if (element.type === "Button") return children.length === 0 ? cellsAcross(element) : Math.max(...children.map(reach));
  if (element.type !== "Box") return cellsAcross(element);
  const gap = Number(props["columnGap"] ?? 0);
  const inner =
    props["flexDirection"] === "column"
      ? Math.max(0, ...children.map(reach))
      : children.reduce<number>((sum, child) => sum + reach(child), 0) + gap * Math.max(0, children.length - 1);
  return Math.max(Number(props["width"] ?? 0), inner) + Number(props["marginLeft"] ?? 0);
}

/** The terminal pane at a body of `columns` cells. */
function atBody(columns: number, surface: "terminal" | "desktop" = "terminal") {
  const base = pane(surface, { columns: 200, rows: 40, placement: "dock" });
  return { ...base, props: { ...base.props, bodyColumns: columns } } as const;
}


const SPAWN = {
  tool_use_id: "toolu_1",
  prompt: "Fix the parser.",
  description: "Fix the parser",
  subagentType: "oh-my-claudeagent:executor",
  provider: { plugin: "oh-my-claudeagent", tier: "user" },
  parentModel: "claude-opus-5-5",
  background: false,
  fork: false,
} as const;

function agentEngine(on: Parameters<typeof world>[0]): void {
  on("agent.spawn", () => ({ model: "claude-sonnet-5-5", agentId: "a-1" }));
  on("turn.step", async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: "", toolUses: [], stopReason: "end_turn", usage: usage(1200, 300) };
  });
  on("turn.complete", (_$, e) => ({ text: e.answer }));
}

// Another plugin's close reaches the pane's close feature with origin `plugin`; a test cannot
// raise the person's Esc, whose back-to-contents path the visual captures cover.
const CLOSER: Plugin = {
  name: "closer",
  register(on) {
    on("command.run", { command: "close-omca" }, async ($) => {
      await $.ui.close({ id: "omca" });
      return { text: "" };
    });
  },
};

const closeRun = {
  command: "close-omca",
  args: "",
  origin: { kind: "composer" },
  presentation: { isFullscreen: true, columns: 120 },
} as const;

test("/omca opens the pane focused and closable by Esc on the Agents tab, sized to the terminal", async ($, on) => {
  const w = world(on, FILES);

  expect(await $.command.run(run(""))).toEqual({});

  expect(w.opened).toEqual([{ id: "omca", title: "OMCA", focus: true, closeOnEscape: true, backgroundColor: "transparent", rows: 12, columns: 56 }]);
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  const tree = await ui.drawn();
  expect(barOf(tree)).toBe(BARE_BAR);
  expect(rows(tree)[1]).toBe(`${"━".repeat(6)}${"─".repeat(widthOf(DOCK_120) - 6)}`);
  expect(rows(tree)[3]).toContain("No agents yet");
  expect((childrenOf(nodeByKey(tree, "tabs-0") as Node) as Node[]).map((tab) => [tab.props?.["hotkey"], tab.props?.["label"]])).toEqual([
    ["1", "Agents"],
    ["2", "Tasks"],
    ["3", "Evidence"],
    ["4", "Notes"],
    ["5", "Stats"],
    ["6", "Doctor"],
  ]);
  await ui.unmount();
});

test("/omca asks for the full seat only with the full argument, before or after a subcommand", async ($, on) => {
  const w = world(on, FILES);
  for (const args of ["", "stats", "full", "full stats", "doctor full"]) await $.command.run(run(args));

  expect(w.opened.map((open) => (open as { placement?: string }).placement)).toEqual([undefined, undefined, "full", "full", "full"]);
});

test("a terminal too narrow to dock in the fullscreen layout takes the whole window, and one outside it never asks", async ($, on) => {
  const w = world(on, FILES);
  const at = (columns: number, isFullscreen: boolean, args = "") => $.command.run({ ...run(args, columns), presentation: { isFullscreen, columns } });

  await at(109, true);
  await at(110, true);
  await at(80, false);
  await at(80, false, "full");

  expect(w.opened.map((open) => (open as { placement?: string }).placement)).toEqual(["full", undefined, undefined, "full"]);
});

test("/omca full names an unknown word as the subcommand, and a trailing full does not rescue one", async ($, on) => {
  const w = world(on, FILES);
  const unknown = (name: string) => ({ text: `Unknown /omca subcommand "${name}". Usage: /omca [full] [stats|doctor]` });

  expect(await $.command.run(run("full plan"))).toEqual(unknown("plan"));
  expect(await $.command.run(run("plan full"))).toEqual(unknown("plan"));
  expect(w.opened).toEqual([]);
});

const minHeightOf = (tree: unknown): unknown => (isNode(tree) ? tree.props?.["minHeight"] : "no tree");

test("a full pane draws at the rows it is given, an inline one at its clamp", async ($, on) => {
  world(on, FILES);
  await $.command.run(run("full"));
  const dock = pane("terminal", { columns: 120, rows: 40, placement: "dock" });
  const drawnAt = async (placement: "full" | "inline", bodyRows: number) => {
    const ui = await $.ui.mount({ ...dock, props: { ...dock.props, placement, scroll: { offset: 0, bodyRows } } });
    const drawn = await ui.drawn();
    await ui.unmount();
    return drawn;
  };

  const full = await drawnAt("full", 38);
  expect(minHeightOf(full)).toBeUndefined();
  expect(rows(full)[1]).toBe(`${"━".repeat(6)}${"─".repeat(usableColumns(dock.props.bodyColumns) - 7)}`);
  const inline = await drawnAt("inline", 0);
  expect(minHeightOf(inline)).toBe(11);
  expect(rows(inline)[1]).not.toContain("─");
});

test("/omca says why when the pane is open but no surface has placed it", async ($, on) => {
  const reason = "the attached surfaces place no panes; it is seated when one that places panes attaches";
  const w = world(on, FILES);
  w.unplaced = reason;

  expect(await $.command.run(run(""))).toEqual({ text: `The OMCA pane is open but not drawn yet: ${reason}` });
});

test("/omca answers one plain sentence when no surface is attached", async ($, on) => {
  const w = world(on, FILES);
  w.unplaced = "no-surface";

  expect(await $.command.run(run(""))).toEqual({
    text: "No surface is attached to this session, as under claude -p, so the OMCA pane is not drawn. Run /omca in a terminal or the Desktop app.",
  });
});

test("/omca keeps the floor reason when the terminal is too narrow", async ($, on) => {
  const w = world(on, FILES);
  w.unplaced = "needs 144 columns, has 100";

  expect(await $.command.run(run(""))).toEqual({ text: "The OMCA pane is open but not drawn yet: needs 144 columns, has 100" });
});

test("the dock takes 45% of the terminal between 56 and 96 columns, and grows to 120 while the transcript keeps 100", async ($, on) => {
  const w = world(on, FILES);
  for (const columns of [80, 120, 160, 200, 220, 250, 300]) await $.command.run(run("", columns));

  expect(w.opened).toMatchObject([56, 56, 72, 100, 120, 120, 120].map((columns) => ({ columns })));
});

test("the tab bar draws the widest look that fits, and drops the badges only when nothing narrower is left", async ($, on) => {
  world(on, FILES);
  await $.command.run(run(""));
  const bar = async (body: number, key?: string) => {
    const ui = await $.ui.mount(atBody(body));
    if (key !== undefined) await ui.press({ key });
    const tabs = barOf(await ui.drawn());
    await ui.unmount();
    return tabs;
  };
  const tight = "1 Agents  2 Tasks  3 Evidence  4 Notes  5 Stats  6 Doctor";
  const initials = "1 Agents  2 T  3 E  4 N  5 S  6 D";

  expect(await bar(66)).toBe(WIDE_BAR);
  expect(await bar(65)).toBe(tight);
  expect(await bar(61)).toBe(tight);
  expect(await bar(60)).toBe(BARE_BAR);
  expect(await bar(49)).toBe(BARE_BAR);
  expect(await bar(48)).toBe(initials);
  expect(await bar(37)).toBe(initials);
  expect(await bar(36)).toBe("Agents T E N S D");
  expect(await bar(39, "3")).toBe("1 A  2 T  3 Evidence  4 N  5 S  6 D");
});

async function busy($: Engine, on: On) {
  const w = world(on, { ...FILES, ...Object.fromEntries([taskFile("1", "completed"), taskFile("2", "pending")]), [LEDGER]: ledger([...ENTRIES, ["lint", "just lint", 1, "2026-10-02T11:50:00Z"]]) });
  agentEngine(on);
  await $.command.run(run("doctor"));
  await $.command.run(run(""));
  await $.agent.spawn(SPAWN);
  w.agents = [{ id: "a-1", description: "Fix the parser", type: "oh-my-claudeagent:executor", status: "running" }];
  return w;
}

test("each tab's badge says what is at work, how far the plan is and what fails now", async ($, on) => {
  await busy($, on);
  const ui = await $.ui.mount(atBody(90));

  expect(barOf(await ui.drawn())).toBe("1 Agents ●1   2 Tasks 1/2   3 Evidence ✗1   4 Notes   5 Stats   6 Doctor ✗2");
  await ui.unmount();
});

test("the badges go once their reason does: the agent ends and the failing check passes", async ($, on) => {
  const w = await busy($, on);
  const ui = await $.ui.mount(atBody(90));

  await $.turn.complete({ answer: "done", durationMs: 4, isAborted: false, turnId: "t-1", reason: "answer", agentId: "a-1", usage: usage(2000, 500) });
  w.agents = [];
  write(w, LEDGER, ledger(ENTRIES));
  await w.clock.advance(2000);

  expect(barOf(await ui.drawn())).toBe("1 Agents   2 Tasks 1/2   3 Evidence   4 Notes   5 Stats   6 Doctor ✗2");
  await ui.unmount();
});

test("with Nerd Font glyphs a space parts each badge's icon from its count", async ($, on) => {
  world(on, { ...FILES, [LEDGER]: ledger([["lint", "just lint", 1, "2026-10-02T11:50:00Z"]]) }, {}, { OMCA_GLYPHS: "nerd" });
  await $.command.run(run(""));
  const ui = await $.ui.mount(atBody(90));

  expect(barOf(await ui.drawn())).toContain("3 Evidence \u{f057} 1");
  await ui.unmount();
});

test("a setup that only warns puts no badge on the Doctor tab", async ($, on) => {
  on("state.get", { plugin: "oh-my-claudeagent", key: "doctor" } as never, () => ({ value: { value: { checks: [{ level: "warn" }, { level: "ok" }] }, version: 1 } as never }));
  world(on, FILES);
  await $.command.run(run(""));
  const ui = await $.ui.mount(atBody(90));

  expect(barOf(await ui.drawn())).toBe(WIDE_BAR);
  await ui.unmount();
});

test("at every width the tab bar, its badges and the line under it stay inside the pane", async ($, on) => {
  await busy($, on);
  for (let body = 20; body <= 90; body += 1) {
    const ui = await $.ui.mount(atBody(body));
    const tree = await ui.drawn();
    const width = usableColumns(body) - 1;
    const bar = nodeByKey(tree, "tabs-0") as Node;
    // One cell for each card's focus bar; the first one's sits in the gutter.
    expect(cellsAcross(bar) + childrenOf(bar).length + Number(bar.props?.["marginLeft"]), `body ${body}`).toBeLessThanOrEqual(width);
    expect(displayWidth(rows(tree)[1] ?? ""), `body ${body}`).toBe(width);
    await ui.unmount();
  }
  const narrow = await $.ui.mount(atBody(32));
  expect(barOf(await narrow.drawn())).toBe("Agents T E N S D");
  await narrow.unmount();
});

test("on desktop each tab is a labelled Button with its hotkey, and the bar leaves the scrollbar two cells", async ($, on) => {
  const w = world(on, FILES);
  w.surfaces = ["desktop"];
  await $.command.run(run("stats"));
  const tabs = async (body: number) => {
    const ui = await $.ui.mount(atBody(body, "desktop"));
    const bar = (await ui.find({ key: "tabs-0" })) as unknown as { props: Record<string, unknown>; children: { props: { key: string; label: string; dimColor?: boolean } }[] };
    await ui.unmount();
    return bar;
  };
  const textAcross = (bar: Awaited<ReturnType<typeof tabs>>) => bar.children.map((tab) => `${tab.props.key}: ${tab.props.label}`).join(" ".repeat(Number(bar.props["columnGap"])));

  expect(textAcross(await tabs(73))).toBe("1: Agents   2: Tasks   3: Evidence   4: Notes   5: Stats   6: Doctor");
  expect(textAcross(await tabs(72))).toBe("1: Agents  2: Tasks  3: Evidence  4: Notes  5: Stats  6: Doctor");
  expect(textAcross(await tabs(67))).toBe("1: A  2: T  3: E  4: N  5: Stats  6: D");
  expect((await tabs(73)).children.filter((tab) => tab.props.dimColor !== true).map((tab) => tab.props.key)).toEqual(["5"]);
  for (let body = 39; body <= 90; body += 1) expect(displayWidth(textAcross(await tabs(body))), `body ${body}`).toBeLessThanOrEqual(usableColumns(body) - 2);
});

test("the line under the tab bar thickens beneath the open tab, and a short or inline pane leaves it out", async ($, on) => {
  world(on, FILES);
  await $.command.run(run(""));
  const ui = await $.ui.mount(atBody(66));
  const line = (before: number, heavy: number) => `${"─".repeat(before)}${"━".repeat(heavy)}${"─".repeat(62 - before - heavy)}`;

  expect(rows(await ui.drawn())[1]).toBe(line(0, 8));
  await ui.press({ key: "3" });
  expect(rows(await ui.drawn())[1]).toBe(line(21, 10));
  expect(rows(await ui.drawn())[2]).toBe(" ");
  await ui.unmount();

  const drawn = async (size: Size) => {
    const short = await $.ui.mount(pane("terminal", size));
    const all = rows(await short.drawn());
    await short.unmount();
    return all.filter((row) => row.startsWith("━") || row.startsWith("─")).length;
  };
  expect(await drawn({ columns: 120, rows: 24, placement: "dock" })).toBeGreaterThan(0);
  expect(await drawn({ columns: 120, rows: 23, placement: "dock" })).toBe(0);
  expect(await drawn({ columns: 120, rows: 40, placement: "inline" })).toBe(0);
});

test("the ASCII line under the tab bar is = beneath the open tab and - elsewhere", async ($, on) => {
  world(on, FILES, {}, { OMCA_GLYPHS: "ascii" });
  await $.command.run(run(""));
  const ui = await $.ui.mount(atBody(66));

  expect(rows(await ui.drawn())[1]).toBe(`${"=".repeat(8)}${"-".repeat(54)}`);
  await ui.unmount();
});

test("the terminal tree starts its rows one column in and the desktop one does not", async ($, on) => {
  world(on, FILES);
  await $.command.run(run(""));
  const root = async (surface: "terminal" | "desktop") => {
    const ui = await $.ui.mount(pane(surface, DOCK_120));
    const tree = (await ui.drawn()) as unknown as Node;
    await ui.unmount();
    return [tree.props?.["paddingLeft"], tree.props?.["width"], nodeByKey(tree, "tabs-0")?.props?.["marginLeft"]];
  };

  expect(await root("terminal")).toEqual([1, usableColumns(bodyColumns(DOCK_120)), -1]);
  expect(await root("desktop")).toEqual([undefined, usableColumns(bodyColumns(DOCK_120)), undefined]);
});

test("the wheel moves the list under it, and the gutter and the column past the rows belong to none", async ($, on) => {
  const w = world(on, FILES);
  let spawned = 0;
  let reachedEngine = 0;
  on("agent.spawn", () => ({ model: "claude-sonnet-5-5", agentId: `a-${++spawned}` }));
  on("ui.scroll", () => ((reachedEngine += 1), {}));
  await $.command.run(run(""));
  for (let n = 1; n <= 6; n++) await $.agent.spawn(SPAWN);
  w.agents = Array.from({ length: 6 }, (_, n) => ({ id: `a-${n + 1}`, description: "Fix the parser", type: "oh-my-claudeagent:executor", status: "running" as const }));
  const size: Size = { columns: 120, rows: 14, placement: "dock" };
  const ui = await $.ui.mount(pane("terminal", size));
  const wheel = async (column: number) => {
    await $.ui.scroll({ component: "Pane", requestId: "omca", offset: 0, origin: { kind: "person" }, pointer: { column, row: 3 }, by: 1, bodyRows: 10, contentRows: 11 });
    return rows(await ui.drawn()).filter((row) => row.startsWith("↑"));
  };

  expect(await wheel(0)).toEqual([]);
  expect(await wheel(widthOf(size) + 1)).toEqual([]);
  expect(await wheel(widthOf(size))).toEqual(["↑ 1 more"]);
  const before = reachedEngine;
  expect(await wheel(1)).toEqual(["↑ 2 more"]);
  expect(reachedEngine).toBe(before);
  await ui.unmount();
});

test("on desktop the wheel is left to the engine, and a tab press keeps a pane element focused for the next hotkey", async ($, on) => {
  let reachedEngine = 0;
  on("ui.scroll", () => ((reachedEngine += 1), {}));
  const w = world(on, FILES);
  w.surfaces = ["desktop"];
  await $.command.run(run(""));
  const ui = await $.ui.mount(pane("desktop", DOCK_120));

  await $.ui.scroll({ component: "Pane", requestId: "omca", offset: 0, origin: { kind: "person" }, pointer: { column: 1, row: 3 }, by: 1, bodyRows: 36, contentRows: 40 });
  expect(reachedEngine).toBe(1);

  await ui.press({ key: "3" });
  await w.clock.advance(0);
  expect(focusRequests(w.logs)).toEqual(["3"]);
  await ui.unmount();
});

test("each tab key shows its tab, on the terminal and the desktop", async ($, on) => {
  world(on, FILES);
  await $.command.run(run(""));

  for (const surface of ["terminal", "desktop"] as const) {
    const ui = await $.ui.mount(pane(surface, DOCK_120));
    const drawn = async (key: string) => {
      await ui.press({ key });
      return rows(await ui.drawn()).join("\n");
    };

    expect(await drawn("2")).toContain("No tasks yet.");
    expect(await drawn("3")).toContain("✓ passing");
    expect(await drawn("4")).toContain("sample · 1 note");
    expect(await drawn("5")).toContain("No runs yet");
    expect(await drawn("6")).toContain("checks pass");
    expect(await drawn("1")).toContain("No agents yet");
    expect((await ui.find({ key: "1" }))?.props["dimColor"]).toBeUndefined();
    await ui.unmount();
  }
});

test("the Stats and Doctor tabs load what they show when their key is pressed, and a redraw reads nothing", async ($, on) => {
  const metrics = `${ROOT}/.omca/metrics/${SESSION}`;
  const w = world(on, { ...FILES, [`${metrics}/a-1.json`]: metric("a-1") });
  await $.command.run(run(""));
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  const redraw = async () => {
    w.reads.length = 0;
    await ui.redraw();
    return rows(await ui.drawn()).join("\n");
  };

  expect(w.lists).not.toContain(metrics);
  await ui.press({ key: "5" });
  expect(w.lists).toContain(metrics);
  expect(await redraw()).toContain("1 agent run in 1 session");
  expect(w.reads).toEqual([]);

  await ui.press({ key: "6" });
  expect(await redraw()).toContain("checks pass");
  expect(w.reads).toEqual([]);
  await ui.press({ key: "1" });
  w.reads.length = 0;
  await ui.press({ key: "6" });
  expect(w.reads).toEqual([]);
  await ui.unmount();
});

test("/omca stats and /omca doctor open the pane on their tabs", async ($, on) => {
  world(on, FILES);

  for (const surface of ["terminal", "desktop"] as const) {
    await $.command.run(run("stats"));
    const ui = await $.ui.mount(pane(surface, DOCK_120));
    const open = async () => {
      const tabs = await ui.findAll({ type: "Button" });
      if (surface === "desktop") return tabs.filter((tab) => /^[1-6]$/.test(tab.key ?? "") && tab.props["dimColor"] !== true).map((tab) => tab.key);
      return rows(await ui.drawn())[1]?.indexOf("━");
    };
    const at = surface === "desktop" ? { stats: ["5"], doctor: ["6"] } : { stats: 32, doctor: 39 };

    expect(await open()).toEqual(at.stats);
    expect(rows(await ui.drawn()).join("\n")).toContain("No runs yet");
    await $.command.run(run("doctor"));
    await ui.redraw();
    expect(await open()).toEqual(at.doctor);
    expect(rows(await ui.drawn()).join("\n")).toContain("checks pass");
    await ui.unmount();
  }
});

test("the Evidence and Notes tabs load again after the session state is reset", async ($, on) => {
  const atoms = resettableState(on);
  const w = world(on, FILES);
  await $.command.run(run(""));
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  const loaded = async () => {
    await ui.press({ key: "3" });
    await ui.redraw();
    const evidence = rows(await ui.drawn()).join("\n");
    await ui.press({ key: "4" });
    await ui.redraw();
    return [evidence.includes("✓ passing"), rows(await ui.drawn()).includes("sample · 1 note")];
  };
  expect(await loaded()).toEqual([true, true]);

  atoms.reset("pane");
  atoms.reset("ledger");
  await w.clock.advance(2000);

  expect(await loaded()).toEqual([true, true]);
  await ui.unmount();
});

test("an agent's lane appears on agent.spawn, adds up its steps and ends on turn.complete", async ($, on) => {
  const w = world(on, FILES);
  agentEngine(on);
  await $.command.run(run(""));
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  const lane = async () => (await ui.find({ key: "open-a-1" }))?.text;
  const status = async () => rows(await ui.drawn()).find((row) => row.includes("tokens") || row.includes("working"));

  await $.agent.spawn(SPAWN);
  w.agents = [{ id: "a-1", description: "Fix the parser", type: "oh-my-claudeagent:executor", status: "running" }];
  expect(await lane()).toContain("executor  Fix the parser");
  expect(await lane()).toContain("0s");
  expect(await status()).toContain("1 working");

  await drain($.turn.step({ turnId: "t-1", index: 0, model: "claude-sonnet-5-5", effort: "high", messageCount: 1, agentId: "a-1" }));
  await w.clock.advance(66_000);
  expect(await lane()).toContain("1m06s");

  await $.turn.complete({
    answer: "done",
    durationMs: 66_000,
    isAborted: false,
    turnId: "t-1",
    reason: "answer",
    agentId: "a-1",
    usage: usage(2000, 500),
  });
  await w.clock.advance(4000);
  expect(await status()).toContain("1 finished · 2.5k tokens");
  expect(await status()).not.toContain("working");
  expect(await lane()).toContain("done");
  expect(await lane()).toContain("1m06s");
  await ui.unmount();
});

test("the pane timer ends a row the agent list no longer holds and picks up new evidence, until the pane closes", { plugins: [CLOSER] }, async ($, on) => {
  const w: World = world(on, FILES);
  agentEngine(on);
  await $.command.run(run(""));
  const ui = await $.ui.mount(pane("terminal", { columns: 200, rows: 50, placement: "dock" }));
  await $.agent.spawn(SPAWN);
  w.agents = [{ id: "a-1", description: "Fix the parser", type: "oh-my-claudeagent:executor", status: "running" }];
  const shown = async () => rows(await ui.drawn()).join("\n");

  await w.clock.advance(2000);
  expect(await shown()).toContain("1 working");

  w.agents = [];
  write(w, LEDGER, ledger([...ENTRIES, ["test", "just test", 0, "2026-10-02T12:00:00Z"]]));
  await w.clock.advance(2000);
  expect(await shown()).toContain("1 finished");
  expect(await shown()).not.toContain("working");
  expect((await ui.find({ key: "open-a-1" }))?.text).toContain("ended");
  await ui.press({ key: "3" });
  expect(await shown()).toContain("1 of 6");

  await $.command.run(closeRun);
  const reads = w.reads.length;
  write(w, LEDGER, ledger(ENTRIES));
  await w.clock.advance(6000);
  expect(w.reads.length).toBe(reads);
  await ui.unmount();
});

test("a pane tick reads the evidence ledger again only after it changes", async ($, on) => {
  const w = world(on, FILES);
  const ledgerReads = () => w.contentReads.filter((path) => path === LEDGER).length;
  await $.command.run(run(""));

  write(w, LEDGER, ledger([...ENTRIES, ["test", "just test", 0, "2026-10-02T12:00:00Z"]]));
  await w.clock.advance(2000);
  const changed = ledgerReads();
  expect(changed).toBeGreaterThan(0);

  await w.clock.advance(6000);
  expect(ledgerReads()).toBe(changed);
});

test("a session that starts with the pane already open restarts its refresh timer", async ($, on) => {
  const w = world(on, { ...FILES, [LEDGER]: ledger([...ENTRIES, ["test", "just test", 0, "2026-10-02T12:00:00Z"]]) });
  w.panes = [{ id: "omca", title: "OMCA", isShown: true, isFocused: false, isPlaced: true }];
  on("session.start", (_$, e) => ({ cwd: e.cwd }));
  on("command.register", (_$, e) => ({ value: { command: e.name } }));
  await $.session.start({ cwd: ROOT, surface: "terminal", isInteractive: true });
  const ui = await $.ui.mount(pane("terminal", { columns: 200, rows: 50, placement: "dock" }));
  await ui.press({ key: "3" });
  expect(rows(await ui.drawn()).join("\n")).toContain("Reading the evidence ledger…");

  await w.clock.advance(2000);
  expect(rows(await ui.drawn()).join("\n")).toContain("1 of 6");
  await ui.unmount();
});

test("a tab that fails to draw shows why in its place, and the tab row stays", async ($, on) => {
  const atoms = new Map<string, { value: unknown; version: number }>();
  on("state.get", (_$, e) => (e.key === "lanes" ? { deny: "lanes unreadable" } : { value: atoms.get(e.key) ?? { value: undefined, version: 0 } }));
  on("state.set", (_$, e) => {
    const version = (atoms.get(e.key)?.version ?? 0) + 1;
    atoms.set(e.key, { value: e.value, version });
    return { value: { isSet: true, version } };
  });
  world(on, FILES);
  await $.command.run(run(""));
  const ui = await $.ui.mount(pane("terminal", { columns: 120, rows: 40, placement: "dock" }));
  const tree = await ui.drawn();
  expect(barOf(tree)).toBe(BARE_BAR);
  expect(rows(tree).slice(2)).toEqual([" ", "✗ The agents tab failed: lanes unreadable"]);
  await ui.unmount();
});

test("drawing the pane reads, stats and lists nothing, whatever the tab, size or surface", async ($, on) => {
  const w = world(on, FILES);
  agentEngine(on);
  await $.command.run(run(""));
  await $.agent.spawn(SPAWN);
  w.reads.length = 0;

  for (const size of SIZES) {
    for (const surface of ["terminal", "desktop"] as const) {
      const ui = await $.ui.mount(pane(surface, size));
      expect(w.reads, `${size.columns} ${size.placement} ${surface} mount`).toEqual([]);
      for (const key of ["2", "3", "4", "5", "6", "1"]) {
        await ui.press({ key });
        w.reads.length = 0;
        await ui.redraw();
        expect(w.reads, `${size.columns} ${size.placement} ${surface} tab ${key}`).toEqual([]);
      }
      await ui.unmount();
    }
  }
});

// It walks every tab and the agent page at each size on two surfaces: 4.2 s on a CI runner, near the default 5 s.
test("every row stays inside the body less the close-mark gutter at 80, 120 and 200 columns, docked and inline", async ($, on) => {
  const w = world(on, FILES);
  agentEngine(on);
  await $.command.run(run(""));
  await $.agent.spawn({ ...SPAWN, description: "Rename every widget_id reference across the export and import paths" });
  write(w, LEDGER, ledger([...ENTRIES, ["manual", `bun scripts/qa/visual.ts ${"agent-view ".repeat(12)}`, 0, "2026-10-02T12:00:00Z"]]));
  await w.clock.advance(2000);

  for (const size of SIZES) {
    for (const surface of ["terminal", "desktop"] as const) {
      const room = surface === "terminal" ? widthOf(size) : usableColumns(bodyColumns(size));
      const ui = await $.ui.mount(pane(surface, size));
      // A row the desktop wraps itself has no width of its own to hold to the body.
      const isWrapped = (child: unknown) => surface === "desktop" && isNode(child) && child.props?.["flexWrap"] === "wrap";
      const fits = async (where: string) => {
        for (const child of topRows(await ui.drawn())) {
          // The tab cards' focus bars are held to the width in their own test. A desktop lane row is
          // one cell over: hooks/tabs/agents.ts counts one cell between its mascot and card and sets two.
          const key = isNode(child) ? String(child.props?.["key"] ?? "") : "";
          if (isWrapped(child) || key === "tabs-0") continue;
          expect(reach(child), `${size.columns} ${size.placement} ${surface} ${where}`).toBeLessThanOrEqual(room);
        }
      };
      for (const key of ["1", "2", "3", "4", "5", "6"]) {
        await ui.press({ key });
        await fits(`tab ${key}`);
      }
      await ui.press({ key: "1" });
      await ui.press({ key: "open-a-1" });
      expect((await ui.find({ key: "v" }))?.props["hotkey"], `${size.columns} ${size.placement} ${surface}`).toBe("v");
      await fits("agent page");
      await ui.press({ key: "b" });
      await ui.unmount();
    }
  }
});

test("OMCA_GLYPHS=ascii draws every glyph from the ASCII set", async ($, on) => {
  world(on, FILES, {}, { OMCA_GLYPHS: "ascii" });
  agentEngine(on);
  await $.command.run(run("", 80));
  await $.agent.spawn(SPAWN);
  const ui = await $.ui.mount(pane("terminal", { columns: 80, rows: 40, placement: "inline" }));

  expect((await ui.find({ key: "open-a-1" }))?.text).toContain("executor");
  expect(barOf(await ui.drawn())).toContain("*1");
  for (const key of ["1", "2", "3", "4", "5", "6"]) {
    await ui.press({ key });
    await ui.redraw();
    expect(rows(await ui.drawn()).filter((row) => !isAscii(row)), key).toEqual([]);
  }
  await ui.unmount();
});

test("by default every tab draws Nerd Font glyphs, each one before a space or at a row's end", async ($, on) => {
  const w = world(on, FILES, {}, { OMCA_GLYPHS: "" });
  agentEngine(on);
  await $.command.run(run(""));
  await $.agent.spawn(SPAWN);
  w.agents = [{ id: "a-1", description: "Fix the parser", type: "oh-my-claudeagent:executor", status: "running" }];
  const ui = await $.ui.mount(pane("terminal", { columns: 200, rows: 50, placement: "dock" }));
  const glued: string[] = [];
  let icons = 0;
  for (const key of ["1", "2", "3", "4", "5", "6"]) {
    await ui.press({ key });
    for (const row of rows(await ui.drawn())) {
      icons += [...row.matchAll(/[\u{e000}-\u{f8ff}]/gu)].length;
      glued.push(...[...row.matchAll(/[\u{e000}-\u{f8ff}](?=\S)/gu)].map(() => `${key}: ${row}`));
    }
  }
  expect(icons).toBeGreaterThan(0);
  expect(glued).toEqual([]);
  await ui.unmount();
});

const RUNNING = {
  tool_use_id: "toolu_1",
  prompt: "Fix the heading parser.",
  description: "Fix the heading parser",
  subagentType: "oh-my-claudeagent:executor",
  provider: { plugin: "oh-my-claudeagent", tier: "user" },
  parentModel: "claude-opus-5-5",
  background: true,
  fork: false,
} as const;

async function runningAgent($: Engine, on: On, surfaces: World["surfaces"]) {
  const w = world(on, FILES);
  w.surfaces = surfaces;
  on("agent.spawn", () => ({ model: "claude-sonnet-5-5", agentId: "a-1" }));
  on("turn.complete", (_$, e) => ({ text: e.answer }));
  await $.command.run(run(""));
  await $.agent.spawn(RUNNING);
  w.agents = [{ id: "a-1", description: "", type: "x", status: "running" }];
  return w;
}

test("with a terminal attached the timer redraws every second while the Agents tab shows a running agent", async ($, on) => {
  const w = await runningAgent($, on, ["terminal"]);
  const ui = await $.ui.mount(pane("terminal"));
  const before = w.invalidations;
  await w.clock.advance(5000);
  expect(w.invalidations - before).toBe(5);
  await ui.unmount();
});

for (const surfaces of [["desktop"], ["vscode"], []] as const) {
  test(`the timer never redraws over 5 seconds when surfaces is ${JSON.stringify(surfaces)}`, async ($, on) => {
    const w = await runningAgent($, on, [...surfaces]);
    const ui = await $.ui.mount(pane("terminal"));
    const before = w.invalidations;
    await w.clock.advance(5000);
    expect(w.invalidations).toBe(before);
    await ui.unmount();
  });
}

test("the timer redraws the Tasks tab too while an agent runs", async ($, on) => {
  const w = await runningAgent($, on, ["terminal"]);
  const ui = await $.ui.mount(pane("terminal"));
  await ui.press({ key: "2" });
  await w.clock.settle();
  const before = w.invalidations;
  await w.clock.advance(5000);
  expect(w.invalidations - before).toBe(5);
  await ui.unmount();
});

test("the timer never redraws for a screen reader", async ($, on) => {
  on("session.info", () => ({ value: { transcriptPath: "", isScreenReader: true } as never }));
  const w = await runningAgent($, on, ["terminal"]);
  const ui = await $.ui.mount(pane("terminal"));
  const before = w.invalidations;
  await w.clock.advance(5000);
  expect(w.invalidations).toBe(before);
  await ui.unmount();
});

test("the timer never redraws once no agent runs", async ($, on) => {
  const w = await runningAgent($, on, ["terminal"]);
  const ui = await $.ui.mount(pane("terminal"));
  await $.turn.complete({ answer: "done", durationMs: 4, isAborted: false, turnId: "t-1", reason: "answer", agentId: "a-1", usage: usage(2000, 500) });
  w.agents = [];
  await w.clock.advance(2000);
  const before = w.invalidations;
  await w.clock.advance(5000);
  expect(w.invalidations).toBe(before);
  await ui.unmount();
});

test("the timer stops redrawing when the Agents and Tasks tabs are left", async ($, on) => {
  const w = await runningAgent($, on, ["terminal"]);
  const ui = await $.ui.mount(pane("terminal"));
  await ui.press({ key: "3" });
  await w.clock.settle();
  const before = w.invalidations;
  await w.clock.advance(5000);
  expect(w.invalidations).toBe(before);
  await ui.unmount();
});

test("the timer reads the surfaces again on each tick", async ($, on) => {
  const w = await runningAgent($, on, ["desktop"]);
  const ui = await $.ui.mount(pane("terminal"));
  await w.clock.advance(3000);
  const before = w.invalidations;
  w.surfaces = ["desktop", "terminal"];
  await w.clock.advance(3000);
  expect(w.invalidations - before).toBe(3);
  await ui.unmount();
});

const ledgerReads = (w: World) => w.contentReads.filter((path) => path === LEDGER).length;
const MORE = ledger([...ENTRIES, ["test", "just test", 0, "2026-10-02T12:00:00Z"]]);

// The test engine cannot raise the engine's own `state.set`, so the focus hook is covered through the value read at open.
const sessionStates = (on: On) => on("session.state", (_$, e) => ({ status: e.status }));
const reportsState = (on: On, status: "busy" | "waiting" | "idle" | undefined) =>
  on("session.info", () => ({ value: { transcriptPath: "", ...(status === undefined ? {} : { state: { status } }) } as never }));
const reportsFocus = (on: On, focus: () => "focused" | "blurred" | "unknown") =>
  on("state.get", { plugin: "engine", key: "focus" } as never, () => ({ value: { value: focus(), version: 1 } as never }));

test("an idle session stops the pane's redraws, and busy brings them back after one read at once", async ($, on) => {
  sessionStates(on);
  const w = await runningAgent($, on, ["terminal"]);
  const ui = await $.ui.mount(pane("terminal"));
  await w.clock.advance(2000);

  await $.session.state({ status: "idle" });
  const idle = w.invalidations;
  await w.clock.advance(5000);
  expect(w.invalidations).toBe(idle);

  const before = ledgerReads(w);
  write(w, LEDGER, MORE);
  await $.session.state({ status: "busy" });
  expect(ledgerReads(w)).toBeGreaterThan(before);
  const resumed = w.invalidations;
  await w.clock.advance(3000);
  expect(w.invalidations - resumed).toBe(3);
  await ui.unmount();
});

test("a session waiting on the person keeps the pane's redraws", async ($, on) => {
  sessionStates(on);
  const w = await runningAgent($, on, ["terminal"]);
  const ui = await $.ui.mount(pane("terminal"));

  await $.session.state({ status: "waiting", waitingFor: "permission prompt" });
  const before = w.invalidations;
  await w.clock.advance(3000);
  expect(w.invalidations - before).toBe(3);
  await ui.unmount();
});

test("a pane opened while the session is idle starts no timer until the session is busy", async ($, on) => {
  sessionStates(on);
  reportsState(on, "idle");
  const w = await runningAgent($, on, ["terminal"]);
  const ui = await $.ui.mount(pane("terminal"));
  const before = w.invalidations;
  await w.clock.advance(5000);
  expect(w.invalidations).toBe(before);

  await $.session.state({ status: "busy" });
  const resumed = w.invalidations;
  await w.clock.advance(3000);
  expect(w.invalidations - resumed).toBe(3);
  await ui.unmount();
});

test("a pane opened while the window is blurred starts no timer until a session starts with it focused", async ($, on) => {
  let focus: "focused" | "blurred" | "unknown" = "blurred";
  reportsFocus(on, () => focus);
  on("session.start", (_$, e) => ({ cwd: e.cwd }));
  on("command.register", (_$, e) => ({ value: { command: e.name } }));
  const w = await runningAgent($, on, ["terminal"]);
  const ui = await $.ui.mount(pane("terminal"));
  const before = w.invalidations;
  await w.clock.advance(5000);
  expect(w.invalidations).toBe(before);

  focus = "focused";
  w.panes = [{ id: "omca", title: "OMCA", isShown: true, isFocused: false, isPlaced: true }];
  await $.session.start({ cwd: ROOT, surface: "terminal", isInteractive: true });
  const resumed = w.invalidations;
  await w.clock.advance(3000);
  expect(w.invalidations - resumed).toBe(3);
  await ui.unmount();
});

for (const focus of ["focused", "unknown"] as const) {
  test(`a window whose focus is ${focus}, and a session that reports no state, keep the pane's redraws`, async ($, on) => {
    reportsFocus(on, () => focus);
    reportsState(on, undefined);
    const w = await runningAgent($, on, ["terminal"]);
    const ui = await $.ui.mount(pane("terminal"));
    const before = w.invalidations;
    await w.clock.advance(3000);
    expect(w.invalidations - before).toBe(3);
    await ui.unmount();
  });
}

test("a turn's end still refreshes an open pane while it is paused", async ($, on) => {
  sessionStates(on);
  const w = world(on, FILES);
  agentEngine(on);
  await $.command.run(run(""));
  await $.session.state({ status: "idle" });

  const before = ledgerReads(w);
  write(w, LEDGER, MORE);
  await $.turn.complete({ answer: "done", durationMs: 4, isAborted: false, turnId: "t-1", reason: "answer" });
  expect(ledgerReads(w)).toBeGreaterThan(before);
});

test("a paused pane that is closed stays closed when the session turns busy", { plugins: [CLOSER] }, async ($, on) => {
  sessionStates(on);
  const w = world(on, FILES);
  await $.command.run(run(""));
  await $.session.state({ status: "idle" });
  await $.command.run(closeRun);

  const before = ledgerReads(w);
  write(w, LEDGER, MORE);
  await $.session.state({ status: "busy" });
  await w.clock.advance(6000);
  expect(ledgerReads(w)).toBe(before);
});

test("a subagent spawn opens no pane: the transcript reports agents, and /omca opens the pane focused", async ($, on) => {
  const w = world(on, FILES);
  agentEngine(on);

  await $.agent.spawn(SPAWN);
  await $.agent.spawn({ ...SPAWN, isTeammate: true });
  expect(w.opened).toEqual([]);

  await $.command.run(run(""));
  expect(w.opened).toEqual([{ id: "omca", title: "OMCA", focus: true, closeOnEscape: true, backgroundColor: "transparent", rows: 12, columns: 56 }]);
});

const metric = (agentId: string) =>
  JSON.stringify({
    session_id: SESSION,
    agent_id: agentId,
    agent_type: "oh-my-claudeagent:executor",
    model: "claude-sonnet-5-5",
    effort: "high",
    started_at: "2026-10-01T09:00:00.000Z",
    ended_at: "2026-10-01T09:02:00.000Z",
    duration_ms: 120_000,
    input_tokens: 40_000,
    output_tokens: 6_000,
    estimated_cost_usd: 0.14,
    outcome: "completed",
    evidence_logged: true,
  });

test("the Stats tab reads the records again after a turn, and writes nothing when they have not changed", async ($, on) => {
  const atoms = new Map<string, { value: unknown; version: number }>();
  const sets: string[] = [];
  on("state.get", (_$, e) => ({ value: atoms.get(e.key) ?? { value: undefined, version: 0 } }));
  on("state.set", (_$, e) => {
    sets.push(e.key);
    const version = (atoms.get(e.key)?.version ?? 0) + 1;
    atoms.set(e.key, { value: e.value, version });
    return { value: { isSet: true, version } };
  });
  const metrics = `${ROOT}/.omca/metrics/${SESSION}`;
  const w = world(on, { ...FILES, [`${metrics}/a-1.json`]: metric("a-1") });
  agentEngine(on);
  await $.command.run(run(""));
  await $.command.run(run("stats"));
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  const headline = async () => rows(await ui.drawn()).find((row) => row.includes("agent run"));
  expect(await headline()).toContain("1 agent run in 1 session");

  const turn = () => $.turn.complete({ answer: "done", durationMs: 4, isAborted: false, turnId: "t-1", reason: "answer" });
  const statsWrites = () => sets.filter((key) => key === "stats").length;
  const before = statsWrites();
  await turn();
  expect(statsWrites()).toBe(before);

  write(w, `${metrics}/a-2.json`, metric("a-2"));
  await turn();
  await ui.redraw();
  expect(statsWrites()).toBe(before + 1);
  expect(await headline()).toContain("2 agent runs in 1 session");
  await ui.unmount();
});
