import type { On, RenderElement } from "claude-code";
import { expect, test } from "claude-code/testing";
import { RENAMES } from "../../src/core/agent-names.ts";
import { joinPath, normalizePath } from "../../src/core/path.ts";
import { displayWidth, usableColumns } from "../../src/core/ui-kit.ts";
import {
  bodyColumns,
  cellsAcross,
  childrenOf,
  isAscii,
  isNode,
  LAYOUTS,
  linkAt,
  nodeByKey,
  pane,
  POSIX,
  resettableState,
  ROOT,
  rows,
  run,
  SESSION,
  type Size,
  SIZES,
  topRows,
  withoutVersion,
  world,
  type World,
  write,
} from "./world.ts";

const NOW_S = Date.UTC(2026, 9, 2, 12, 0, 0) / 1000;
const USER = {
  agent: "oh-my-claudeagent:orchestrator",
  advisorModel: "fable",
  statusLine: { type: "command", command: "omca-statusline" },
};
const USER_TEXT = `${JSON.stringify(USER, null, 2)}\n`;
const WIDE = { columns: 200, rows: 50, placement: "dock" } as const;
const PAD = " ".repeat(23);

type Engine = World & { writes: string[]; conditional: string[]; release: () => void; started: Promise<void> };

// The calls world.ts leaves out: a held `bun --version`, ast-grep found only as sg, the engine
// version, and writes recorded in order, refused for any path in `refuse`.
function engine(on: On, w: World, options: { hold?: boolean; refuse?: readonly string[]; miss?: boolean; refuseConditionOnLink?: boolean } = {}): Engine {
  w.version = "2.1.336";
  let release = () => {};
  let started = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const e: Engine = Object.assign(w, { writes: [], conditional: [], release, started: new Promise<void>((resolve) => (started = resolve)) });
  const output = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } });
  on("process.run", async (_$, call) => {
    if (call.argv[0] === "bun") {
      started();
      if (options.hold === true) await held;
      return output("1.4.2\n");
    }
    return call.argv[0] === "sg" ? output("ast-grep 0.39.0\n") : { deny: "spawn ast-grep ENOENT" };
  });
  on("fs.write", (_$, call) => {
    const path = w.spelled(call.path);
    e.writes.push(path);
    if (options.refuse?.includes(path) === true) return { deny: "EACCES: permission denied" };
    if (call.ifVersion === undefined) {
      write(w, path, call.text);
      return { value: undefined };
    }
    e.conditional.push(path);
    if (options.refuseConditionOnLink === true && w.links.has(normalizePath(w.layout.platform, path))) {
      return { deny: "refused: a condition takes a file, not a link or a directory" };
    }
    const held = w.files.get(path)?.mtimeMs ?? 0;
    if (options.miss === true || held !== call.ifVersion) return { value: { isSet: false, version: held } };
    write(w, path, call.text);
    return { value: { isSet: true, version: held + 1 } };
  });
  on("fs.copy", (_$, call) => {
    const path = w.spelled(call.to);
    e.writes.push(path);
    if (options.refuse?.includes(path) === true) return { deny: "EACCES: permission denied" };
    const from = w.files.get(w.spelled(call.from));
    if (from === undefined) return { deny: `ENOENT: no such file, ${w.spelled(call.from)}` };
    write(w, path, from.text);
    return { value: undefined };
  });
  return e;
}

const textOf = (element: unknown): string => (typeof element === "string" ? element : isNode(element) ? childrenOf(element).map(textOf).join("") : "");

// Every row the tree takes in the body, a column Box spread into the rows it holds.
function lines(element: unknown): string[] {
  if (!isNode(element)) return [textOf(element)];
  if (element.type === "Box" && element.props?.["flexDirection"] === "column") return childrenOf(element).flatMap(lines);
  return [textOf(element)];
}

const bodyLines = (tree: RenderElement): string[] => topRows(tree).flatMap(lines);

const local = (s: number) => new Date(s * 1000).toTimeString().slice(0, 5);

function body(tree: RenderElement): string[] {
  const drawn = rows(tree);
  return drawn.slice(drawn.findIndex((row) => row.startsWith("r: ")));
}

const CHECKS = [
  " ✓ OK    Claude Code   2.1.336 meets the 2.1.336 floor",
  " ✓ OK    bun           bun 1.4.2 is on PATH",
  " ✓ OK    omca server   Last hook call 2 min ago",
  " ✓ OK    ast-grep      sg 0.39.0 is on PATH",
  " ✓ OK    Options       showBand on",
  " ✓ OK    Task tools    On, as OMCA requires",
  " ✓ OK    Agent models  Each agent keeps the model tier it declares",
  " ✓ OK    Effort cap    No maxEffortLevel, so agents run at the effort they declare",
  " ✓ OK    Mod policy    Mods you install may load",
  " ✓ OK    Hooks         Neither disableAllHooks nor allowManagedHooksOnly is set",
  " ✓ OK    Output style  OMCA Default is forced by the plugin",
  " ✓ OK    Main agent    Sessions start as oh-my-claudeagent:orchestrator",
  " ✓ OK    Advisor       advisorModel fable, and nothing here keeps it off",
];
const STATUS_ROW = ` ! WARN  Status line   No refreshInterval, so it redraws on events only and goes stale while${PAD}agents run${PAD}i: Add refreshInterval 5`;

for (const layout of LAYOUTS) {
  const suffix = layout === POSIX ? "" : ` (${layout.name})`;
  const SETTINGS = layout.settings;
  const CLAUDE_MD = joinPath(layout.platform, layout.home, ".claude", "CLAUDE.md");
  const FILES = {
    [`${layout.root}/.omca/state/session/${SESSION}.json`]: JSON.stringify({ session_id: SESSION, last_hook_at: NOW_S - 120, verification: null }),
    [CLAUDE_MD]: "# Mine\n",
    [SETTINGS]: USER_TEXT,
  };

  test(`/omca doctor opens the Doctor page, draws the loading state while the checks run, then the problem rows and one folded line for the passing checks${suffix}`, async ($, on) => {
    const w = engine(on, world(on, FILES, structuredClone(USER), {}, layout), { hold: true });

    const pending = $.command.run(run("doctor", 120));
    await w.started;
    const ui = await $.ui.mount(pane("terminal", WIDE));
    expect(rows(await ui.drawn()).at(-1)).toBe("Running the checks…");
    w.release();
    expect(await pending).toEqual({});

    expect(w.opened).toEqual([{ id: "omca", title: "OMCA", focus: true, closeOnEscape: true, backgroundColor: "transparent", rows: 12, columns: 56 }]);
    expect(body(await ui.drawn())).toEqual([
      `r: Run again   ! 2 warn  ✓ 13 ok  checked ${local(NOW_S)}`,
      " ! WARN  OMCA          Could not read this mod's version from its manifest",
      STATUS_ROW,
      "o: Show passing   ✓ 13 ok · Claude Code, bun, omca server, ast-grep, Options, Task tools, Agen…",
    ]);
    await ui.press({ key: "o" });
    expect(body(await ui.drawn())).toEqual([
      `r: Run again   ! 2 warn  ✓ 13 ok  checked ${local(NOW_S)}`,
      " ! WARN  OMCA          Could not read this mod's version from its manifest",
      STATUS_ROW,
      "o: Hide passing",
      ...CHECKS,
    ]);
    await ui.press({ key: "o" });
    expect(w.reads).not.toContain(CLAUDE_MD);
    expect(w.writes).toEqual([]);

    const manifest = w.reads.find((path) => path.endsWith("/.claude-plugin/plugin.json")) ?? "";
    write(w, manifest, '{ "name": "oh-my-claudeagent", "version": "3.0.0" }');
    await ui.press({ key: "r" });
    expect(body(await ui.drawn()).slice(0, 3)).toEqual([
      `r: Run again   ! 1 warn  ✓ 14 ok  checked ${local(NOW_S)}`,
      STATUS_ROW,
      "o: Show passing   ✓ 14 ok · OMCA, Claude Code, bun, omca server, ast-grep, Options, Task tools…",
    ]);
    await ui.unmount();
  });

  test(`i backs up settings.json, then adds refreshInterval inside statusLine at the file's indent${suffix}`, async ($, on) => {
    const w = engine(on, world(on, FILES, structuredClone(USER), {}, layout));
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("terminal", WIDE));

    await ui.press({ key: "i" });

    const after = USER_TEXT.replace('"command": "omca-statusline"\n', '"command": "omca-statusline",\n    "refreshInterval": 5\n');
    expect(w.writes).toEqual([`${SETTINGS}.omca-bak`, SETTINGS]);
    expect(w.files.get(`${SETTINGS}.omca-bak`)?.text).toBe(USER_TEXT);
    expect(w.files.get(SETTINGS)?.text).toBe(after);
    expect(body(await ui.drawn()).slice(1, 14)).toEqual([
      "✓ Added refreshInterval 5 to statusLine in ~/.claude/settings.json",
      "  Backup: ~/.claude/settings.json.omca-bak",
      "  --- ~/.claude/settings.json.omca-bak",
      "  +++ ~/.claude/settings.json",
      "  @@ -3,6 +3,7 @@",
      "   \"advisorModel\": \"fable\",",
      "   \"statusLine\": {",
      "     \"type\": \"command\",",
      "-    \"command\": \"omca-statusline\"",
      "+    \"command\": \"omca-statusline\",",
      "+    \"refreshInterval\": 5",
      "   }",
      " }",
    ].map((line, index) => (index < 5 ? line : `  ${line}`)));
    expect((await ui.find({ type: "Text", text: '  -    "command": "omca-statusline"' }))?.props["color"]).toBe("error");
    expect((await ui.find({ type: "Text", text: '  +    "refreshInterval": 5' }))?.props["color"]).toBe("success");
    expect((await ui.find({ type: "Text", text: "  --- ~/.claude/settings.json.omca-bak" }))?.props["dimColor"]).toBe(true);
    expect(await ui.find({ key: "i" })).toBeUndefined();
    await ui.unmount();
  });

  test(`a settings.json with a byte order mark is fixed, and keeps its mark${suffix}`, async ($, on) => {
    const mark = String.fromCharCode(0xfeff);
    const w = engine(on, world(on, { ...FILES, [SETTINGS]: `${mark}${USER_TEXT}` }, structuredClone(USER), {}, layout));
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("terminal", WIDE));

    await ui.press({ key: "i" });

    const after = `${mark}${USER_TEXT.replace('"command": "omca-statusline"\n', '"command": "omca-statusline",\n    "refreshInterval": 5\n')}`;
    expect(w.writes).toEqual([`${SETTINGS}.omca-bak`, SETTINGS]);
    expect(w.files.get(`${SETTINGS}.omca-bak`)?.text).toBe(`${mark}${USER_TEXT}`);
    expect(w.files.get(SETTINGS)?.text).toBe(after);
    await ui.unmount();
  });

  test(`a fix refuses a file that changed since the check, and writes nothing${suffix}`, async ($, on) => {
    const w = engine(on, world(on, FILES, structuredClone(USER), {}, layout));
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("terminal", WIDE));

    write(w, SETTINGS, `${USER_TEXT}\n`);
    await ui.press({ key: "i" });

    expect(w.writes).toEqual([]);
    expect(w.files.get(SETTINGS)?.text).toBe(`${USER_TEXT}\n`);
    expect(body(await ui.drawn())[1]).toBe(
      "✗ ~/.claude/settings.json changed since the check, so it was left alone; press r to check again",
    );
    await ui.unmount();
  });

  test(`a conditional write that misses leaves the backup and reports the change${suffix}`, async ($, on) => {
    const w = engine(on, world(on, FILES, structuredClone(USER), {}, layout), { miss: true });
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("terminal", WIDE));

    await ui.press({ key: "i" });

    expect(w.writes).toEqual([`${SETTINGS}.omca-bak`, SETTINGS]);
    expect(w.files.get(SETTINGS)?.text).toBe(USER_TEXT);
    expect(w.files.get(`${SETTINGS}.omca-bak`)?.text).toBe(USER_TEXT);
    expect(body(await ui.drawn())[1]).toBe(
      "✗ ~/.claude/settings.json changed since the check, so it was left alone; press r to check again",
    );
    await ui.unmount();
  });

  test(`a settings.json that is a link takes the plain write, which a conditional write refuses${suffix}`, async ($, on) => {
    const w = engine(on, world(on, FILES, structuredClone(USER), {}, layout), { refuseConditionOnLink: true });
    linkAt(w, SETTINGS);
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("terminal", WIDE));

    await ui.press({ key: "i" });

    const after = USER_TEXT.replace('"command": "omca-statusline"\n', '"command": "omca-statusline",\n    "refreshInterval": 5\n');
    expect(w.writes).toEqual([`${SETTINGS}.omca-bak`, SETTINGS]);
    expect(w.conditional).toEqual([]);
    expect(w.files.get(SETTINGS)?.text).toBe(after);
    expect(body(await ui.drawn())[1]).toBe("✓ Added refreshInterval 5 to statusLine in ~/.claude/settings.json");
    await ui.unmount();
  });

  test(`a stat with no version takes the plain write${suffix}`, async ($, on) => {
    const w = engine(on, world(on, FILES, structuredClone(USER), {}, layout));
    withoutVersion(w, SETTINGS);
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("terminal", WIDE));

    await ui.press({ key: "i" });

    const after = USER_TEXT.replace('"command": "omca-statusline"\n', '"command": "omca-statusline",\n    "refreshInterval": 5\n');
    expect(w.conditional).toEqual([]);
    expect(w.files.get(SETTINGS)?.text).toBe(after);
    expect(body(await ui.drawn())[1]).toBe("✓ Added refreshInterval 5 to statusLine in ~/.claude/settings.json");
    await ui.unmount();
  });

  test(`a failed backup aborts the fix before the file is touched${suffix}`, async ($, on) => {
    const w = engine(on, world(on, FILES, structuredClone(USER), {}, layout), { refuse: [`${SETTINGS}.omca-bak`] });
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("terminal", WIDE));

    await ui.press({ key: "i" });

    expect(w.writes).toEqual([`${SETTINGS}.omca-bak`]);
    expect(w.files.get(SETTINGS)?.text).toBe(USER_TEXT);
    expect(body(await ui.drawn())[1]).toBe(
      "✗ Could not write the backup ~/.claude/settings.json.omca-bak, so ~/.claude/settings.json is unchanged: EACCES: permission denied",
    );
    expect(await ui.find({ key: "i" })).toBeDefined();
    await ui.unmount();
  });

  test(`a failed write after the backup leaves the file as it was and names the backup${suffix}`, async ($, on) => {
    const w = engine(on, world(on, FILES, structuredClone(USER), {}, layout), { refuse: [SETTINGS] });
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("terminal", WIDE));

    await ui.press({ key: "i" });

    expect(w.writes).toEqual([`${SETTINGS}.omca-bak`, SETTINGS]);
    expect(w.files.get(SETTINGS)?.text).toBe(USER_TEXT);
    expect(w.files.get(`${SETTINGS}.omca-bak`)?.text).toBe(USER_TEXT);
    expect(body(await ui.drawn())[1]).toBe(
      "✗ Could not write ~/.claude/settings.json: EACCES: permission denied; ~/.claude/settings.json.omca-bak holds the original",
    );
    await ui.unmount();
  });

  test(`a settings.json gone since the check is reported, and nothing is written${suffix}`, async ($, on) => {
    const w = engine(on, world(on, FILES, structuredClone(USER), {}, layout));
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("terminal", WIDE));

    w.files.delete(SETTINGS);
    await ui.press({ key: "i" });

    expect(w.writes).toEqual([]);
    expect(body(await ui.drawn())[1]).toBe(`✗ Could not read ~/.claude/settings.json: ENOENT: no such file, ${SETTINGS}`);
    await ui.unmount();
  });

  test(`CLAUDE_CONFIG_DIR moves the settings file the doctor reads and fixes, and HOME/.claude is never read${suffix}`, async ($, on) => {
    const config = layout === POSIX ? "/cfg" : "D:\\cfg";
    const moved = joinPath(layout.platform, config, "settings.json");
    const files = { [moved]: USER_TEXT, [SETTINGS]: "{}\n" };
    const w = engine(on, world(on, files, structuredClone(USER), { CLAUDE_CONFIG_DIR: config }, layout));
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("terminal", WIDE));

    expect(body(await ui.drawn()).find((row) => row.startsWith(" ! WARN  Status line"))).toBe(STATUS_ROW);
    await ui.press({ key: "i" });
    expect(w.writes).toEqual([`${moved}.omca-bak`, moved]);
    const homeConfig = `${joinPath(layout.platform, layout.home, ".claude")}/`;
    expect(w.reads.filter((path) => path.startsWith(homeConfig))).toEqual([]);
    await ui.unmount();
  });

  test(`the page's empty state offers r, and a failed run shows its reason with r to run again${suffix}`, async ($, on) => {
    const atoms = resettableState(on);
    const w = engine(on, world(on, FILES, structuredClone(USER), {}, layout));
    await $.command.run(run("doctor"));
    atoms.reset("doctor");
    const ui = await $.ui.mount(pane("desktop", { columns: 120, rows: 40, placement: "dock" }));
    expect(rows(await ui.drawn()).slice(-2)).toEqual(["The doctor checks have not run in this session.", "r: Run checks"]);

    w.version = undefined;
    await ui.press({ key: "r" });
    expect(rows(await ui.drawn()).slice(-2)).toEqual(["✗ The checks failed: version unavailable", "r: Run again"]);
    w.version = "2.1.336";
    await ui.press({ key: "r" });
    expect(rows(await ui.drawn()).find((row) => row.startsWith(" ! WARN  Status line"))).toBe(
      " ! WARN  Status line  No refreshInterval, so it redraws on events only  and goes stale while agents run  i: Add refreshInterval 5",
    );
    await ui.unmount();
  });

  test(`the page's hotkeys are r, i and o, never a pane key, and every row fits at 80, 120 and 200 columns on both surfaces${suffix}`, async ($, on) => {
    const w = engine(on, world(on, FILES, structuredClone(USER), {}, layout));
    await $.command.run(run("doctor"));
    w.reads.length = 0;

    for (const size of SIZES) {
      for (const surface of ["terminal", "desktop"] as const) {
        const room = usableColumns(bodyColumns(size));
        const ui = await $.ui.mount(pane(surface, size));
        const keys = async () =>
          (await ui.findAll({ type: "Button" })).map((button) => String(button.props["hotkey"])).filter((key) => !/^[1-9]$/.test(key)).sort();
        if (w.writes.length === 0) {
          expect(await keys()).toEqual(["i", "o", "r"]);
          await ui.press({ key: "i" });
          w.settings = { ...structuredClone(USER), statusLine: { ...USER.statusLine, refreshInterval: 5 } };
          await ui.press({ key: "r" });
        }
        // The terminal windows the applied diff and the rows, so its fold can sit below the window.
        const isFoldDrawn = (await ui.findAll({ type: "Box" })).some((box) => box.key === "passing");
        if (surface === "desktop") expect(isFoldDrawn).toBe(true);
        expect(await keys()).toEqual(isFoldDrawn ? ["o", "r"] : ["r"]);
        for (const child of topRows(await ui.drawn())) {
          expect(cellsAcross(child), `${size.columns} ${size.placement} ${surface}`).toBeLessThanOrEqual(room);
        }
        await ui.unmount();
      }
    }
    expect(w.writes).toEqual([`${SETTINGS}.omca-bak`, SETTINGS]);
  });

  test(`when every check passes the tab is the head row and the folded line, and o shows the rows and hides them again${suffix}`, async ($, on) => {
    const fixed = { ...structuredClone(USER), statusLine: { ...USER.statusLine, refreshInterval: 5 } };
    const w = engine(on, world(on, FILES, fixed, {}, layout));
    await $.command.run(run("doctor", 120));
    const manifest = w.reads.find((path) => path.endsWith("/.claude-plugin/plugin.json")) ?? "";
    write(w, manifest, '{ "name": "oh-my-claudeagent", "version": "3.0.0" }');
    const ui = await $.ui.mount(pane("terminal", WIDE));
    await ui.press({ key: "r" });

    const head = `r: Run again   ✓ 15 ok  checked ${local(NOW_S)}`;
    const folded = "o: Show passing   ✓ 15 ok · OMCA, Claude Code, bun, omca server, ast-grep, Options, Task tools…";
    expect(body(await ui.drawn())).toEqual([head, folded]);

    await ui.press({ key: "o" });
    expect(body(await ui.drawn())).toEqual([
      head,
      "o: Hide passing",
      " ✓ OK    OMCA          oh-my-claudeagent 3.0.0 is loaded",
      ...CHECKS,
      " ✓ OK    Status line   Refreshes every 5 s as well as on events",
    ]);

    await ui.press({ key: "o" });
    expect(body(await ui.drawn())).toEqual([head, folded]);

    await ui.press({ key: "o" });
    await ui.press({ key: "r" });
    expect(body(await ui.drawn())).toEqual([head, folded]);
    await ui.unmount();
  });

  test(`Desktop folds the passing checks under the problem rows, and o shows them${suffix}`, async ($, on) => {
    engine(on, world(on, FILES, structuredClone(USER), {}, layout));
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("desktop", WIDE));

    const closed = body(await ui.drawn());
    expect(closed).toHaveLength(4);
    expect(closed[1]).toStartWith(" ! WARN  OMCA ");
    expect(closed[2]).toStartWith(" ! WARN  Status line ");
    expect(closed[2]).toEndWith("i: Add refreshInterval 5");
    expect(closed[3]).toBe("o: Show passing   ✓ 13 ok · Claude Code, bun, omca server, ast-grep, Options, Task tools, Agen…");

    await ui.press({ key: "o" });
    expect(body(await ui.drawn()).slice(3)).toEqual(["o: Hide passing", ...CHECKS]);
    await ui.unmount();
  });

  test(`OMCA_GLYPHS=ascii draws the doctor's marks and separators from the ASCII set${suffix}`, async ($, on) => {
    engine(on, world(on, FILES, structuredClone(USER), { OMCA_GLYPHS: "ascii" }, layout));
    await $.command.run(run("doctor", 80));
    const ui = await $.ui.mount(pane("terminal", { columns: 80, rows: 40, placement: "inline" }));
    const drawn = body(await ui.drawn());
    expect(drawn[0]).toBe(`r: Run again   ! 2 warn  + 13 ok  checked ${local(NOW_S)}`);
    expect(drawn[1]).toBe(`[! WARN] OMCA          Could not read this mod's version from its${PAD}manifest`);
    expect(drawn[3]).toBe("o: Show passing   + 13 ok - Claude Code, bun, omca server, ast-grep, O...");
    await ui.press({ key: "o" });
    const opened = body(await ui.drawn());
    expect(opened).toContain("[+ OK]   Claude Code   2.1.336 meets the 2.1.336 floor");
    expect(opened.at(-2)).toBe("  v 11 more - ^v scroll");
      expect(rows(await ui.drawn()).filter((row) => !isAscii(row))).toEqual([]);
    await ui.unmount();
  });
}

test("the Options row reports the options the mod loaded with, whatever settings.json holds", { options: { showBand: false } }, async ($, on) => {
  const configs = { pluginConfigs: { "oh-my-claudeagent@omca": { options: { showBand: true } } } };
  engine(on, world(on, {}, configs));
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));

  await ui.press({ key: "o" });
  expect(body(await ui.drawn()).find((row) => row.includes("Options"))).toBe(" ✓ OK    Options       showBand off");
  await ui.unmount();
});

const SCROLL = { component: "Pane", requestId: "omca", offset: 0, origin: { kind: "person" } } as const;

for (const [placement, columns, expectedCut] of [
  ["dock", 120, [true, true, false]],
  ["inline", 80, [true, true, true]],
] as const) {
  test(`${placement}: at 30, 40 and 50 rows the Doctor list fits the body, names what is below, and scrolls`, async ($, on) => {
    engine(on, world(on, {}, {}));
    const handed: number[] = [];
    on("ui.scroll", (_$, e) => (handed.push(e.by), {}));
    await $.command.run(run("doctor", 120));
    const opener = await $.ui.mount(pane("terminal", WIDE));
    await opener.press({ key: "o" });
    await opener.unmount();

    const cut: boolean[] = [];
    for (const rowsAvailable of [30, 40, 50]) {
      const ui = await $.ui.mount(pane("terminal", { columns, rows: rowsAvailable, placement }));
      const drawn = bodyLines(await ui.drawn());
      const bodyRows = placement === "dock" ? rowsAvailable - 4 : Math.max(7, Math.min(12, Math.floor(rowsAvailable / 3) - 2));
      const boxes = await ui.findAll({ type: "Box" });
      const checks = boxes.filter((box) => box.key?.startsWith("check-")).length;
      const folds = boxes.filter((box) => box.key === "passing").length;
      const below = drawn.filter((row) => row.includes("more")).at(-1);
      cut.push(below !== undefined);
      if (below === undefined) {
        expect(checks).toBe(15);
        expect(drawn.length).toBeLessThanOrEqual(bodyRows);
      } else {
        expect(below).toBe(`  ↓ ${16 - checks - folds} more · ↑↓ scroll`);
        expect(drawn.length, "the body, and the row that lets the engine scroll").toBe(bodyRows + 1);
      }
      await ui.unmount();
    }
    expect(cut).toEqual([...expectedCut]);
    expect(handed).toEqual([]);
  });
}

test("the arrows, a page key and the wheel move the Doctor list by whole checks, and the engine is left alone", async ($, on) => {
  engine(on, world(on, {}, {}));
  const handed: number[] = [];
  on("ui.scroll", (_$, e) => (handed.push(e.by), {}));
  await $.command.run(run("doctor", 120));
  const size: Size = { columns: 120, rows: 30, placement: "dock" };
  const ui = await $.ui.mount(pane("terminal", size));
  await ui.press({ key: "o" });
  const scroll = (by: number) => $.ui.scroll({ ...SCROLL, by, bodyRows: 26, contentRows: 27 });
  const titles = async () => (await ui.findAll({ type: "Box" })).flatMap((box) => (box.key?.startsWith("check-") === true ? [box.key] : []));
  const edges = async () => bodyLines(await ui.drawn()).filter((row) => row.includes("more"));

  expect((await titles())[0]).toBe("check-mod");
  expect(await edges()).toEqual(["  ↓ 9 more · ↑↓ scroll"]);

  await scroll(1);
  expect((await titles())[0]).toBe("check-server");
  expect(await edges()).toEqual(["  ↑ 1 more", "  ↓ 8 more · ↑↓ scroll"]);

  await scroll(26);
  expect(await edges()).toEqual(["  ↑ 6 more"]);
  expect((await titles()).at(-1)).toBe("check-style");

  await scroll(1);
  expect(await edges()).toEqual(["  ↑ 6 more"]);

  await scroll(-3);
  expect(await edges()).toEqual(["  ↑ 4 more", "  ↓ 2 more · ↑↓ scroll"]);

  await scroll(-100);
  expect((await titles())[0]).toBe("check-mod");
  expect(handed).toEqual([]);
  await ui.unmount();
});

test("Home and End send the Doctor list to its first and last check even when one window is far smaller than the list", async ($, on) => {
  engine(on, world(on, {}, {}));
  await $.command.run(run("doctor", 120));
  const opener = await $.ui.mount(pane("terminal", WIDE));
  await opener.press({ key: "o" });
  await opener.unmount();
  const ui = await $.ui.mount(pane("terminal", { columns: 60, rows: 30, placement: "inline" }));
  const contentRows = bodyLines(await ui.drawn()).length;
  const key = (by: number) => $.ui.scroll({ ...SCROLL, by, bodyRows: contentRows - 1, contentRows });
  const titles = async () => (await ui.findAll({ type: "Box" })).flatMap((box) => (box.key?.startsWith("check-") === true ? [box.key] : []));
  const edges = async () => bodyLines(await ui.drawn()).filter((row) => row.includes("more"));

  expect(contentRows).toBe(9);
  expect(await titles()).toEqual(["check-mod", "check-server"]);
  expect(await edges()).toEqual(["  ↓ 14 more · ↑↓ scroll"]);

  await key(contentRows);
  expect(await titles()).toEqual(["check-style"]);
  expect(await edges()).toEqual(["  ↑ 15 more"]);

  await key(-contentRows);
  expect(await titles()).toEqual(["check-mod", "check-server"]);
  expect(await edges()).toEqual(["  ↓ 14 more · ↑↓ scroll"]);

  await key(contentRows - 1);
  expect(await titles()).toEqual(["check-advisor"]);
  expect(await edges()).toHaveLength(2);
  await ui.unmount();
});

test("a body too short for two checks windows the list down to one check and names what is below", async ($, on) => {
  engine(on, world(on, {}, {}));
  await $.command.run(run("doctor", 120));
  const opener = await $.ui.mount(pane("terminal", WIDE));
  await opener.press({ key: "o" });
  await opener.unmount();
  const ui = await $.ui.mount(pane("terminal", { columns: 120, rows: 8, placement: "dock" }));
  const titles = (await ui.findAll({ type: "Box" })).flatMap((box) => (box.key?.startsWith("check-") === true ? [box.key] : []));
  const drawn = bodyLines(await ui.drawn());

  expect(titles).toEqual(["check-mod"]);
  expect(drawn.at(-2)).toBe("  ↓ 15 more · ↑↓ scroll");
  await ui.unmount();
});

test("the detail sits beside the label only when it gets 50 cells, and stacks under it otherwise", async ($, on) => {
  engine(on, world(on, {}, {}));
  await $.command.run(run("doctor", 120));
  const mount = pane("terminal", WIDE);
  const server = async (bodyColumns: number) => {
    const ui = await $.ui.mount({ ...mount, props: { ...mount.props, bodyColumns } });
    const found = rows(await ui.drawn()).filter((row) => row.includes("omca server"));
    await ui.unmount();
    return found;
  };

  expect(await server(75)).toEqual([" ! WARN  omca server  No hook has reached the server in this session yet  m: Use /mcp"]);
  expect(await server(76)).toEqual([` ! WARN  omca server   No hook has reached the server in this session yet${PAD}m: Use /mcp`]);
});

test("a Doctor list that fits leaves the arrows to the engine, and so does every other tab", async ($, on) => {
  engine(on, world(on, {}, {}));
  const handed: number[] = [];
  on("ui.scroll", (_$, e) => (handed.push(e.by), {}));
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", { columns: 120, rows: 50, placement: "dock" }));

  await $.ui.scroll({ ...SCROLL, by: 1, bodyRows: 46, contentRows: 46 });
  expect(handed).toEqual([1]);

  await ui.unmount();
  const small = await $.ui.mount(pane("terminal", { columns: 120, rows: 30, placement: "dock" }));
  await small.press({ key: "1" });
  await $.ui.scroll({ ...SCROLL, by: 2, bodyRows: 26, contentRows: 40 });
  expect(handed).toEqual([1, 2]);
  await small.unmount();
});

function styleRow(drawn: RenderElement): string | undefined {
  const all = bodyLines(drawn);
  const start = all.findIndex((row) => / (?:WARN|OK) +Output style/.test(row));
  if (start < 0) return undefined;
  const length = all.slice(start + 1).findIndex((row) => /^ [!✓·] [A-Z]+ /.test(row));
  return all
    .slice(start, length < 0 ? undefined : start + 1 + length)
    .join(" ")
    .replace(/\s+/g, " ");
}

test("the Output style row is ok while the plugin forces its style, and says nothing more", async ($, on) => {
  engine(on, world(on, {}, { outputStyle: "Explanatory" }));
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));
  await ui.press({ key: "o" });

  expect(styleRow(await ui.drawn())).toBe(" ✓ OK Output style OMCA Default is forced by the plugin");
  await ui.unmount();
});

test("the Output style row is ok when the user opted out of the forced style, and names what applies", async ($, on) => {
  const w = world(on, {}, {
    outputStyle: "Explanatory",
    pluginConfigs: { "oh-my-claudeagent@omca": { options: { disableForceOrchestrationStyle: true } } },
  });
  w.style = w.style?.replace("force-for-plugin: true\n", "");
  engine(on, w);
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));
  await ui.press({ key: "o" });

  expect(styleRow(await ui.drawn())).toBe(" ✓ OK Output style disableForceOrchestrationStyle is on, so your outputStyle Explanatory applies");
  await ui.unmount();
});

test("the Output style row warns with the active style and the way back when the force is gone and nobody opted out", async ($, on) => {
  const w = world(on, {}, { outputStyle: "Explanatory" });
  w.style = w.style?.replace("force-for-plugin: true\n", "");
  engine(on, w);
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));

  const row = styleRow(await ui.drawn()) ?? "";
  expect(row).toStartWith(" ! WARN Output style Explanatory is the active output style and OMCA Default is not forced;");
  expect(row).toContain("update or reinstall the plugin to restore its force-for-plugin line");
  expect(row).toContain("or choose OMCA Default in /config");
  await ui.unmount();
});

const piece = (props: Record<string, unknown>, run: string) => ({ type: "Text", ...(Object.keys(props).length === 0 ? {} : { props }), children: [run] });
const line = (...pieces: unknown[]) => ({ type: "Text", props: { wrap: "truncate-end" }, children: pieces });

test("a row is a chip with the level's glyph and word on its tone, the label bold, and it lights on hover; the head counts each level with its glyph in its tone", async ($, on) => {
  const status = { [`${ROOT}/.omca/state/session/${SESSION}.json`]: JSON.stringify({ session_id: SESSION, last_hook_at: NOW_S - 120 }) };
  engine(on, world(on, status, structuredClone(USER)));
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));
  await ui.press({ key: "o" });
  const drawn = await ui.drawn();

  expect(childrenOf(nodeByKey(drawn, "head") ?? { type: "" })[1]).toEqual(
    line(
      piece({ color: "warning" }, "!"),
      piece({}, " 2 warn"),
      piece({}, "  "),
      piece({ color: "success" }, "✓"),
      piece({}, " 13 ok"),
      piece({ color: "inactive" }, `  checked ${local(NOW_S)}`),
    ),
  );
  expect(topRows(drawn)).toContainEqual({
    type: "Box",
    props: { key: "check-engine", flexDirection: "column" },
    hover: { backgroundColor: "selectionBg" },
    children: [
      line(
        piece({ color: "inverseText", backgroundColor: "success", weight: "semibold" }, " ✓ OK "),
        piece({}, "   "),
        piece({ weight: "semibold" }, "Claude Code   "),
        piece({}, "2.1.336 meets the 2.1.336 floor"),
      ),
    ],
  });
  expect(childrenOf(nodeByKey(drawn, "check-mod") ?? { type: "" })[0]).toEqual(
    line(
      piece({ color: "inverseText", backgroundColor: "warning", weight: "semibold" }, " ! WARN "),
      piece({}, " "),
      piece({ weight: "semibold" }, "OMCA          "),
      piece({}, "Could not read this mod's version from its manifest"),
    ),
  );
  await ui.unmount();
});

test("an engine older than 2.1.336 fails the Claude Code check", async ($, on) => {
  const w = engine(on, world(on, {}, {}));
  w.version = "2.1.335";
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));
  expect(rows(await ui.drawn())).toContainEqual(expect.stringContaining("Claude Code   2.1.335 is older than 2.1.336, which the OMCA mod needs"));
  await ui.unmount();
});

test("a check that names a command offers it on its own key, which fills the prompt and never submits", async ($, on) => {
  engine(on, world(on, {}, {}));
  const fills: string[] = [];
  on("prompt.fill", (_$, e) => (fills.push(e.text), { isFilled: true }));
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));

  expect(nodeByKey(await ui.drawn(), "action-advisor-0")).toEqual({
    type: "Box",
    props: { key: "action-advisor-0", flexDirection: "row" },
    children: [
      piece({}, " ".repeat(23)),
      { type: "Button", props: { key: "prompt-advisor", hotkey: "a", label: "Use /advisor fable", plain: true }, press: expect.anything() },
    ],
  });
  expect(rows(await ui.drawn()).filter((row) => row.includes(": Use /"))).toEqual([
    ` ! WARN  omca server   No hook has reached the server in this session yet${PAD}m: Use /mcp`,
    ` ! WARN  Main agent    No settings file sets agent, so a session starts as Claude Code's${PAD}default unless it is launched with --agent${PAD}oh-my-claudeagent:orchestrator${PAD}g: Use /oh-my-claudeagent:omca-setup`,
    ` i INFO  Advisor       No advisorModel; /advisor fable turns the advisor on${PAD}a: Use /advisor fable`,
    ` i INFO  Status line   No statusLine is set${PAD}s: Use /oh-my-claudeagent:omca-setup`,
  ]);

  const offered = (await ui.findAll({ type: "Button" })).flatMap((found) => (found.key?.startsWith("prompt-") === true ? [[found.key, found.props["hotkey"]]] : []));
  expect(offered).toEqual([
    ["prompt-server", "m"],
    ["prompt-agent", "g"],
    ["prompt-advisor", "a"],
    ["prompt-statusline", "s"],
  ]);
  for (const key of ["prompt-advisor", "prompt-server", "prompt-agent", "prompt-statusline"]) await ui.press({ key });
  expect(fills).toEqual(["/advisor fable", "/mcp", "/oh-my-claudeagent:omca-setup", "/oh-my-claudeagent:omca-setup"]);
  await ui.unmount();
});

test("two enabled copies, an effort override and question auto-continue each add a warning row, and p fills /plugin", async ($, on) => {
  const settings = {
    ...structuredClone(USER),
    askUserQuestionTimeout: "10m",
    enabledPlugins: { "oh-my-claudeagent@omca": true, "oh-my-claudeagent@omca-local": true },
  };
  engine(on, world(on, {}, settings, { CLAUDE_CODE_EFFORT_LEVEL: "low", CLAUDE_AFK_TIMEOUT_MS: "300000" }));
  const fills: string[] = [];
  on("prompt.fill", (_$, e) => (fills.push(e.text), { isFilled: true }));
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));

  const drawn = rows(await ui.drawn()).join("\n");
  for (const detail of [
    "oh-my-claudeagent is on from omca and omca-local; only the copy loaded first runs its hooks and mod",
    "CLAUDE_CODE_EFFORT_LEVEL low runs every agent at low, whatever it declares",
    "CLAUDE_AFK_TIMEOUT_MS 300000 answers an open question after 5 min idle, so a plan interview can settle on its defaults without you",
  ]) {
    expect(drawn.replace(/\s+/g, " ")).toContain(detail);
  }
  expect(nodeByKey(await ui.drawn(), "prompt-installs")).toMatchObject({ props: { hotkey: "p", label: "Use /plugin" } });
  await ui.press({ key: "prompt-installs" });
  expect(fills).toEqual(["/plugin"]);
  await ui.unmount();
});

test("a question timeout set in project or local settings, which Claude Code ignores, adds no row", async ($, on) => {
  const w = engine(on, world(on, {}, { ...structuredClone(USER), askUserQuestionTimeout: "60s" }));
  w.sources = { user: structuredClone(USER), flag: {}, policy: {}, project: { askUserQuestionTimeout: "5m" }, local: { askUserQuestionTimeout: "60s" } };
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));
  const drawn = rows(await ui.drawn()).join("\n");
  expect(drawn).toContain("Task tools");
  expect(drawn).not.toContain("Questions");
  await ui.unmount();
});

test("the managed question timeout outranks the user's", async ($, on) => {
  const w = engine(on, world(on, {}, structuredClone(USER)));
  w.sources = { user: { ...structuredClone(USER), askUserQuestionTimeout: "5m" }, flag: {}, policy: { askUserQuestionTimeout: "10m" } };
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));
  expect(rows(await ui.drawn()).join("\n").replace(/\s+/g, " ")).toContain(
    "askUserQuestionTimeout 10m answers an open question after 10 min idle, so a plan interview can settle on its defaults without you",
  );
  await ui.unmount();
});

test("an old-name agent memory adds a warning row naming the migrate command, and the doctor writes nothing", async ($, on) => {
  const [old] = Object.keys(RENAMES.agents);
  const memory = `${ROOT}/.claude/agent-memory/oh-my-claudeagent-${old}/MEMORY.md`;
  const w = engine(on, world(on, { [`${ROOT}/.omca/state/session/${SESSION}.json`]: "{}", [memory]: "- [a](a.md)\n" }, structuredClone(USER)));
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));
  expect(body(await ui.drawn()).some((row) => row.includes("omca-setup --migrate"))).toBe(true);
  expect(w.writes).toEqual([]);
  await ui.unmount();
});

test("on Desktop a body too short for two checks still draws every check, with no window and no cue", async ($, on) => {
  const w = world(on, {}, {});
  w.surfaces = ["desktop"];
  engine(on, w);
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("desktop", { columns: 120, rows: 8, placement: "dock" }));
  const checkKeys = async () => (await ui.findAll({ type: "Box" })).flatMap((box) => (box.key?.startsWith("check-") === true ? [box.key] : []));

  expect(await checkKeys()).toHaveLength(5);
  expect(nodeByKey(await ui.drawn(), "passing")).toBeDefined();
  await ui.press({ key: "o" });

  expect(await checkKeys()).toHaveLength(15);
  expect(bodyLines(await ui.drawn()).filter((row) => row.includes("more"))).toEqual([]);
  await ui.unmount();
});

test("the folded line is the key, then the ok glyph in its tone and the count and passing labels dim", async ($, on) => {
  engine(on, world(on, {}, structuredClone(USER)));
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));

  expect(nodeByKey(await ui.drawn(), "passing")).toEqual({
    type: "Box",
    props: { key: "passing", flexDirection: "row", columnGap: 3 },
    children: [
      { type: "Button", props: { key: "o", hotkey: "o", label: "Show passing", plain: true }, press: expect.anything() },
      line(
        piece({ color: "success" }, "✓"),
        piece({ dimColor: true }, " 12 ok · Claude Code, bun, ast-grep, Options, Task tools, Agent models, Eff…"),
      ),
    ],
  });
  await ui.unmount();
});

test("at 56 columns the folded line ends in the ellipsis within the room the key leaves", async ($, on) => {
  engine(on, world(on, {}, structuredClone(USER)));
  await $.command.run(run("doctor", 120));
  const mount = pane("terminal", WIDE);
  const ui = await $.ui.mount({ ...mount, props: { ...mount.props, bodyColumns: 59 } });
  const drawn = await ui.drawn();
  const folded = body(drawn).at(-1) ?? "";

  expect(folded).toBe("o: Show passing   ✓ 12 ok · Claude Code, bun, ast-grep,…");
  expect(displayWidth(folded)).toBeLessThanOrEqual(56);
  for (const child of topRows(drawn)) expect(cellsAcross(child)).toBeLessThanOrEqual(56);
  await ui.unmount();
});
