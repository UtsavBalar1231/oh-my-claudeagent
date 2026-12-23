import type { On, RenderElement, RenderSurface } from "claude-code";
import { type Engine as Plugin, expect } from "claude-code/testing";
import { RENAMES } from "../../src/core/agent-names.ts";
import { joinPath, normalizePath } from "../../src/core/path.ts";
import { usableColumns } from "../../src/core/ui-kit.ts";
import { test } from "./kit.ts";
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
  run,
  SESSION,
  type Size,
  SIZES,
  textOf,
  topRows,
  withoutVersion,
  world,
  type World,
  write,
} from "./world.ts";

const NOW_S = Date.UTC(2026, 9, 2, 12, 0, 0) / 1000;
const USER = {
  agent: "oh-my-claudeagent:orchestrator",
  statusLine: { type: "command", command: "omca-statusline" },
};
const FIXED = { ...USER, statusLine: { ...USER.statusLine, refreshInterval: 5 } };
const USER_TEXT = `${JSON.stringify(USER, null, 2)}\n`;
const AFTER_TEXT = USER_TEXT.replace('"command": "omca-statusline"\n', '"command": "omca-statusline",\n    "refreshInterval": 5\n');
const STATUS_FILE = `${ROOT}/.omca/state/session/${SESSION}.json`;
const SEEN = JSON.stringify({ session_id: SESSION, last_hook_at: NOW_S - 120, verification: null });
const WIDE = { columns: 200, rows: 50, placement: "dock" } as const;
// The terminal keeps a gutter column that a remote surface does not.
const WIDTH = usableColumns(bodyColumns(WIDE)) - 1;
const SHORT: Size = { columns: 120, rows: 20, placement: "dock" };

type Held = { started: Promise<void>; release: () => void };
type Engine = World & { writes: string[]; conditional: string[]; checkRuns: number; hold: () => Held };

// The calls world.ts leaves out: `bun --version`, which a test can hold, ast-grep found only as sg,
// the engine version, and writes recorded in order, refused for any path in `refuse`.
function engine(on: On, w: World, options: { refuse?: readonly string[]; miss?: boolean; refuseConditionOnLink?: boolean } = {}): Engine {
  w.version = "2.1.337";
  let gate: { started: () => void; released: Promise<void> } | undefined;
  const hold = (): Held => {
    let release = () => {};
    let started = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    const running = new Promise<void>((resolve) => (started = resolve));
    gate = { started, released };
    return { started: running, release };
  };
  const e: Engine = Object.assign(w, { writes: [], conditional: [], checkRuns: 0, hold });
  const output = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } });
  on("process.run", async (_$, call) => {
    if (call.argv[0] === "bun") {
      e.checkRuns += 1;
      const held = gate;
      gate = undefined;
      held?.started();
      await held?.released;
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

const local = (s: number) => new Date(s * 1000).toTimeString().slice(0, 5);
const status = (passed: number, of = 14) => `${passed} of ${of} checks pass · checked at ${local(NOW_S)}`;

// The rows of a tree, a column Box and the verdict's words beside the mascot spread into the rows they hold.
function spread(element: unknown): string[] {
  if (!isNode(element)) return [textOf(element)];
  if (element.type === "Box" && element.props?.["key"] === "verdict") return spread(childrenOf(element)[1]);
  if (element.type === "Box" && element.props?.["flexDirection"] === "column") return childrenOf(element).flatMap(spread);
  return [textOf(element)];
}

/** The tab's own rows: what follows the tab bar and, where one is drawn, the rule under it and its blank row. */
function page(tree: RenderElement): string[] {
  const all = topRows(tree).flatMap(spread);
  return all.slice(/^[─-]/.test(all[1] ?? "") ? 3 : 1);
}

/** The page without the blank rows that hold the keys down on the pane's last row. */
function screen(tree: RenderElement): string[] {
  const drawn = page(tree);
  const keys = drawn.findLastIndex((row) => row.startsWith("r: "));
  if (keys !== drawn.length - 1) return drawn;
  const content = drawn.slice(0, keys);
  while (content.at(-1) === " ") content.pop();
  return [...content, drawn[keys] ?? ""];
}

/** The first block under the verdict: a fix's error, or what a fix changed. */
function said(tree: RenderElement): string[] {
  const drawn = screen(tree);
  return drawn.slice(3, drawn.indexOf(" ", 3));
}

const KEYS_CLOSED = "r: Run again  o: Show what works";
const KEYS_OPEN = "r: Run again  o: Hide details";
const working = (count: number, width = WIDTH) => `Working ${"─".repeat(width - "Working ".length - ` ${count} ─`.length)} ${count} ─`;

const OMCA = ["! OMCA  worth a look", "  Could not read this mod's version from its manifest"];
const STATUS_LINE = ["! Status line  worth a look", "  No refreshInterval, so it redraws on events only and goes stale while agents run", "  i: Add refreshInterval 5"];
const NAMES = ["✓ Claude Code   ✓ bun   ✓ omca server   ✓ ast-grep   ✓ Options   ✓ Task tools   ✓ Agent models", "✓ Effort cap   ✓ Mod policy   ✓ Hooks   ✓ Output style   ✓ Main agent"];
const CHECKS = [
  "✓ Claude Code   2.1.337 meets the 2.1.337 floor",
  "✓ bun           bun 1.4.2 is on PATH",
  "✓ omca server   Last hook call 2 min ago",
  "✓ ast-grep      sg 0.39.0 is on PATH",
  "✓ Options       showBand on",
  "✓ Task tools    On, as OMCA requires",
  "✓ Agent models  Each agent keeps the model tier it declares",
  "✓ Effort cap    No maxEffortLevel, so agents run at the effort they declare",
  "✓ Mod policy    Mods you install may load",
  "✓ Hooks         Neither disableAllHooks nor allowManagedHooksOnly is set",
  "✓ Output style  Your outputStyle default applies",
  "✓ Main agent    Sessions start as oh-my-claudeagent:orchestrator",
];

const hotkeys = async (ui: { findAll: (by: { type: "Button" }) => Promise<readonly { props: Record<string, unknown> }[]> }) =>
  (await ui.findAll({ type: "Button" })).map((button) => button.props["hotkey"]);

async function doctorTab($: Plugin, size: Size = WIDE, surface: RenderSurface = "terminal"): Promise<RenderElement> {
  const ui = await $.ui.mount(pane(surface, size));
  const tree = await ui.drawn();
  await ui.unmount();
  return tree;
}

async function narrowed($: Plugin, columns: number): Promise<RenderElement> {
  const mount = pane("terminal", WIDE);
  const ui = await $.ui.mount({ ...mount, props: { ...mount.props, bodyColumns: columns } });
  const tree = await ui.drawn();
  await ui.unmount();
  return tree;
}

for (const layout of LAYOUTS) {
  const suffix = layout === POSIX ? "" : ` (${layout.name})`;
  const SETTINGS = layout.settings;
  const CLAUDE_MD = joinPath(layout.platform, layout.home, ".claude", "CLAUDE.md");
  const FILES = {
    [`${layout.root}/.omca/state/session/${SESSION}.json`]: SEEN,
    [CLAUDE_MD]: "# Mine\n",
    [SETTINGS]: USER_TEXT,
  };

  test(`/omca doctor opens the Doctor page, draws the loading state while the checks run, then the verdict, each problem with its mending key and the checks that work by name${suffix}`, async ($, on) => {
    const w = engine(on, world(on, FILES, structuredClone(USER), {}, layout));
    const held = w.hold();

    const pending = $.command.run(run("doctor", 120));
    await held.started;
    const ui = await $.ui.mount(pane("terminal", WIDE));
    expect(screen(await ui.drawn())).toEqual(["Running the checks…"]);
    expect(await hotkeys(ui)).toEqual(["1", "2", "3", "4", "5", "6"]);
    held.release();
    expect(await pending).toEqual({});

    expect(w.opened).toEqual([{ id: "omca", title: "OMCA", focus: true, closeOnEscape: true, backgroundColor: "transparent", rows: 12, columns: 56 }]);
    expect(screen(await ui.drawn())).toEqual(["2 things need a look", status(12), " ", ...OMCA, " ", ...STATUS_LINE, " ", working(12), ...NAMES, KEYS_CLOSED]);
    await ui.press({ key: "o" });
    expect(screen(await ui.drawn())).toEqual(["2 things need a look", status(12), " ", ...OMCA, " ", ...STATUS_LINE, " ", working(12), ...CHECKS, KEYS_OPEN]);
    await ui.press({ key: "o" });
    expect(screen(await ui.drawn())).toContain(NAMES[0]);
    expect(w.reads).not.toContain(CLAUDE_MD);
    expect(w.writes).toEqual([]);

    const manifest = w.reads.find((path) => path.endsWith("/.claude-plugin/plugin.json")) ?? "";
    write(w, manifest, '{ "name": "oh-my-claudeagent", "version": "3.0.0" }');
    await ui.press({ key: "r" });
    expect(screen(await ui.drawn()).slice(0, 6)).toEqual(["1 thing needs a look", status(13), " ", ...STATUS_LINE]);
    await ui.unmount();
  });

  test(`i backs up settings.json, adds refreshInterval inside statusLine at the file's indent, shows the backup and the diff, and checks again${suffix}`, async ($, on) => {
    const w = engine(on, world(on, FILES, structuredClone(USER), {}, layout));
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("terminal", WIDE));

    w.settings = structuredClone(FIXED);
    await ui.press({ key: "i" });

    expect(w.writes).toEqual([`${SETTINGS}.omca-bak`, SETTINGS]);
    expect(w.files.get(`${SETTINGS}.omca-bak`)?.text).toBe(USER_TEXT);
    expect(w.files.get(SETTINGS)?.text).toBe(AFTER_TEXT);
    expect(screen(await ui.drawn()).slice(0, -3)).toEqual([
      "1 thing needs a look",
      status(13),
      " ",
      "✓ Added refreshInterval 5 to statusLine in",
      "  ~/.claude/settings.json",
      "  Backup: ~/.claude/settings.json.omca-bak",
      "  --- ~/.claude/settings.json.omca-bak",
      "  +++ ~/.claude/settings.json",
      "  @@ -2,6 +2,7 @@",
      '     "agent": "oh-my-claudeagent:orchestrator",',
      '     "statusLine": {',
      '       "type": "command",',
      '  -    "command": "omca-statusline"',
      '  +    "command": "omca-statusline",',
      '  +    "refreshInterval": 5',
      "     }",
      "   }",
      " ",
      ...OMCA,
      " ",
      working(13),
    ]);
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

    expect(w.writes).toEqual([`${SETTINGS}.omca-bak`, SETTINGS]);
    expect(w.files.get(`${SETTINGS}.omca-bak`)?.text).toBe(`${mark}${USER_TEXT}`);
    expect(w.files.get(SETTINGS)?.text).toBe(`${mark}${AFTER_TEXT}`);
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
    expect(said(await ui.drawn()).join(" ")).toBe("✗ ~/.claude/settings.json changed since the check, so it was left alone; press r to check again");
    expect(screen(await ui.drawn())).toContain(STATUS_LINE[2]);
    await ui.press({ key: "r" });
    expect(screen(await ui.drawn()).filter((row) => row.startsWith("✗"))).toEqual([]);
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
    expect(said(await ui.drawn()).join(" ")).toBe("✗ ~/.claude/settings.json changed since the check, so it was left alone; press r to check again");
    await ui.unmount();
  });

  test(`a settings.json that is a link takes the plain write, which a conditional write refuses${suffix}`, async ($, on) => {
    const w = engine(on, world(on, FILES, structuredClone(USER), {}, layout), { refuseConditionOnLink: true });
    linkAt(w, SETTINGS);
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("terminal", WIDE));

    await ui.press({ key: "i" });

    expect(w.writes).toEqual([`${SETTINGS}.omca-bak`, SETTINGS]);
    expect(w.conditional).toEqual([]);
    expect(w.files.get(SETTINGS)?.text).toBe(AFTER_TEXT);
    expect(said(await ui.drawn())[0]).toBe("✓ Added refreshInterval 5 to statusLine in");
    await ui.unmount();
  });

  test(`a stat with no version takes the plain write${suffix}`, async ($, on) => {
    const w = engine(on, world(on, FILES, structuredClone(USER), {}, layout));
    withoutVersion(w, SETTINGS);
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("terminal", WIDE));

    await ui.press({ key: "i" });

    expect(w.conditional).toEqual([]);
    expect(w.files.get(SETTINGS)?.text).toBe(AFTER_TEXT);
    expect(said(await ui.drawn())[0]).toBe("✓ Added refreshInterval 5 to statusLine in");
    await ui.unmount();
  });

  test(`a failed backup aborts the fix before the file is touched${suffix}`, async ($, on) => {
    const w = engine(on, world(on, FILES, structuredClone(USER), {}, layout), { refuse: [`${SETTINGS}.omca-bak`] });
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("terminal", WIDE));

    await ui.press({ key: "i" });

    expect(w.writes).toEqual([`${SETTINGS}.omca-bak`]);
    expect(w.files.get(SETTINGS)?.text).toBe(USER_TEXT);
    expect(said(await ui.drawn()).join(" ")).toBe(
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
    expect(said(await ui.drawn()).join(" ")).toBe(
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
    expect(said(await ui.drawn()).join(" ")).toBe(`✗ Could not read ~/.claude/settings.json: ENOENT: no such file, ${SETTINGS}`);
    await ui.unmount();
  });

  test(`CLAUDE_CONFIG_DIR moves the settings file the doctor reads and fixes, and HOME/.claude is never read${suffix}`, async ($, on) => {
    const config = layout === POSIX ? "/cfg" : "D:\\cfg";
    const moved = joinPath(layout.platform, config, "settings.json");
    const files = { [moved]: USER_TEXT, [SETTINGS]: "{}\n" };
    const w = engine(on, world(on, files, structuredClone(USER), { CLAUDE_CONFIG_DIR: config }, layout));
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("terminal", WIDE));

    expect(screen(await ui.drawn())).toContain(STATUS_LINE[2]);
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
    const ui = await $.ui.mount(pane("desktop", SHORT));
    expect(screen(await ui.drawn())).toEqual(["The checks have not run in this session.", "r: Run the checks"]);

    w.version = undefined;
    await ui.press({ key: "r" });
    expect(screen(await ui.drawn())).toEqual(["✗ The checks failed: version unavailable", "r: Run again"]);
    w.version = "2.1.337";
    await ui.press({ key: "r" });
    expect(screen(await ui.drawn())[0]).toBe("2 things need a look");
    await ui.unmount();
  });

  test(`when every check passes the page is the verdict and the names, and o shows each detail and hides it again${suffix}`, async ($, on) => {
    const w = engine(on, world(on, FILES, structuredClone(FIXED), {}, layout));
    await $.command.run(run("doctor", 120));
    const manifest = w.reads.find((path) => path.endsWith("/.claude-plugin/plugin.json")) ?? "";
    write(w, manifest, '{ "name": "oh-my-claudeagent", "version": "3.0.0" }');
    const ui = await $.ui.mount(pane("terminal", WIDE));
    await ui.press({ key: "r" });

    const closed = [
      "Everything works",
      status(14),
      " ",
      working(14),
      "✓ OMCA   ✓ Claude Code   ✓ bun   ✓ omca server   ✓ ast-grep   ✓ Options   ✓ Task tools",
      "✓ Agent models   ✓ Effort cap   ✓ Mod policy   ✓ Hooks   ✓ Output style   ✓ Main agent",
      "✓ Status line",
      KEYS_CLOSED,
    ];
    expect(screen(await ui.drawn())).toEqual(closed);

    await ui.press({ key: "o" });
    expect(screen(await ui.drawn())).toEqual([
      "Everything works",
      status(14),
      " ",
      working(14),
      "✓ OMCA          oh-my-claudeagent 3.0.0 is loaded",
      ...CHECKS,
      "✓ Status line   Refreshes every 5 s as well as on events",
      KEYS_OPEN,
    ]);

    await ui.press({ key: "o" });
    expect(screen(await ui.drawn())).toEqual(closed);

    await ui.press({ key: "o" });
    await ui.press({ key: "r" });
    expect(screen(await ui.drawn())).toEqual(closed);
    await ui.press({ key: "o" });
    await $.command.run(run("doctor", 120));
    expect(screen(await ui.drawn())).toEqual(closed);
    await ui.unmount();
  });

  test(`OMCA_GLYPHS=ascii draws the doctor's marks and separators from the ASCII set${suffix}`, async ($, on) => {
    engine(on, world(on, FILES, structuredClone(USER), { OMCA_GLYPHS: "ascii" }, layout));
    await $.command.run(run("doctor", 120));
    const ui = await $.ui.mount(pane("terminal", WIDE));
    const rows = [
      "2 things need a look",
      `12 of 14 checks pass - checked at ${local(NOW_S)}`,
      " ",
      ...OMCA,
      " ",
      ...STATUS_LINE,
      " ",
      `Working ${"-".repeat(WIDTH - 13)} 12 -`,
    ];
    expect(screen(await ui.drawn())).toEqual([...rows, ...NAMES.map((row) => row.replaceAll("✓", "+")), KEYS_CLOSED]);
    await ui.press({ key: "o" });
    expect(screen(await ui.drawn())).toEqual([...rows, ...CHECKS.map((row) => row.replace("✓", "+")), KEYS_OPEN]);
    expect(topRows(await ui.drawn()).flatMap(spread).filter((row) => !isAscii(row))).toEqual([]);
    await ui.unmount();
  });
}

test("a broken check is counted in the verdict ahead of any warning, and is listed first", async ($, on) => {
  const w = engine(on, world(on, {}, { agent: "my-agent" }));
  w.version = "2.1.336";
  await $.command.run(run("doctor", 120));
  const drawn = screen(await doctorTab($));

  expect(drawn[0]).toBe("1 thing is broken");
  expect(drawn.filter((row) => /^[✗!i] /.test(row))).toEqual([
    "✗ Claude Code  broken",
    "! OMCA  worth a look",
    "! omca server  worth a look",
    "i Main agent  for your information",
    "i Status line  for your information",
  ]);
  expect(drawn[drawn.indexOf("✗ Claude Code  broken") + 1]).toBe("  2.1.336 is older than 2.1.337, which the OMCA mod needs");
});

test("two broken checks are counted as two", async ($, on) => {
  const w = engine(on, world(on, {}, { disableAllHooks: true }));
  w.version = "2.1.336";
  await $.command.run(run("doctor", 120));

  expect(screen(await doctorTab($))[0]).toBe("2 things are broken");
});

test("a note for your information leaves the verdict at everything works, and is still listed", async ($, on) => {
  const w = engine(on, world(on, { [STATUS_FILE]: SEEN }, { ...structuredClone(FIXED), agent: "my-agent" }));
  await $.command.run(run("doctor", 120));
  const manifest = w.reads.find((path) => path.endsWith("/.claude-plugin/plugin.json")) ?? "";
  write(w, manifest, '{ "name": "oh-my-claudeagent", "version": "3.0.0" }');
  const ui = await $.ui.mount(pane("terminal", WIDE));
  await ui.press({ key: "r" });

  expect(screen(await ui.drawn()).slice(0, 5)).toEqual(["Everything works", status(13), " ", "i Main agent  for your information", "  Sessions start as my-agent, not OMCA's orchestrator"]);
  await ui.unmount();
});

test("the verdict's mascot wears the verdict: failed when broken, working when something needs a look, done when all works", async ($, on) => {
  const w = engine(on, world(on, { [STATUS_FILE]: SEEN }, structuredClone(FIXED)));
  w.surfaces = ["desktop"];
  w.version = "2.1.336";
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("desktop", WIDE));
  const worn = async () => (await ui.findAll({ type: "Svg" })).map((found) => found.props["alt"]);

  expect(await worn()).toEqual(["build-fixer failed"]);
  w.version = "2.1.337";
  await ui.press({ key: "r" });
  expect(await worn()).toEqual(["build-fixer working"]);
  const manifest = w.reads.find((path) => path.endsWith("/.claude-plugin/plugin.json")) ?? "";
  write(w, manifest, '{ "name": "oh-my-claudeagent", "version": "3.0.0" }');
  await ui.press({ key: "r" });
  expect(await worn()).toEqual(["build-fixer done"]);
  await ui.unmount();
});

test("the verdict drops its mascot and keeps its words on a short or narrow pane, and for a screen reader", async ($, on) => {
  let isScreenReader = false;
  on("session.info", () => ({ value: { isScreenReader } as never }));
  engine(on, world(on, {}, {}));
  await $.command.run(run("doctor", 120));
  const has = (tree: RenderElement) => nodeByKey(tree, "mascot-doctor") !== undefined;

  expect(has(await doctorTab($))).toBe(true);
  for (const tree of [await doctorTab($, { columns: 120, rows: 14, placement: "dock" }), await narrowed($, 35)]) {
    expect(has(tree)).toBe(false);
    expect(page(tree)[0]).toBe("3 things need a look");
  }
  expect(has(await narrowed($, 36))).toBe(true);
  isScreenReader = true;
  const spoken = await doctorTab($);
  expect(has(spoken)).toBe(false);
  expect(screen(spoken).slice(0, 2)).toEqual(["3 things need a look", `10 of 14 checks pass · checked at ${local(NOW_S)}`]);
});

test("a narrow pane wraps each problem's detail whole, and the key row shortens the details label", async ($, on) => {
  engine(on, world(on, {}, {}));
  await $.command.run(run("doctor", 120));
  const drawn = screen(await narrowed($, 34));
  const start = drawn.indexOf("! Main agent  worth a look");

  expect(drawn.slice(start + 1, drawn.indexOf(" ", start))).toEqual([
    "  No settings file sets agent,",
    "  so a session starts as",
    "  Claude Code's default unless",
    "  it is launched with --agent",
    "  oh-my-claudeagent:orchestrat",
    "  or",
    "  g: Use /oh-my-claudeagent:o…",
  ]);
  expect(drawn.at(-1)).toBe("r: Run again  o: Details");
});

test("running again keeps the last results on screen and says it is checking, and a second press meanwhile starts nothing", async ($, on) => {
  const w = engine(on, world(on, {}, {}));
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));
  const held = w.hold();

  const pending = ui.press({ key: "r" });
  await held.started;
  await ui.redraw();
  const during = screen(await ui.drawn());
  expect(during.slice(0, 4)).toEqual(["3 things need a look", "Checking again…", " ", "! OMCA  worth a look"]);
  const second = ui.press({ key: "r" });
  held.release();
  await Promise.all([pending, second]);

  expect(w.checkRuns).toBe(2);
  expect(screen(await ui.drawn())[1]).toBe(`10 of 14 checks pass · checked at ${local(NOW_S)}`);
  await ui.unmount();
});

test("tab 6 runs the checks the first time it is shown, and not again after that", async ($, on) => {
  const w = engine(on, world(on, {}, {}));
  await $.command.run(run("", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));
  expect(w.checkRuns).toBe(0);

  await ui.press({ key: "6" });
  expect(w.checkRuns).toBe(1);
  expect(screen(await ui.drawn())[0]).toBe("3 things need a look");

  await ui.press({ key: "1" });
  await ui.press({ key: "6" });
  expect(w.checkRuns).toBe(1);
  await ui.unmount();
});

const EVERY_PROMPT = {
  outputStyle: "OMCA Default",
  statusLine: { type: "command", command: "other" },
  enabledPlugins: { "oh-my-claudeagent@omca": true, "oh-my-claudeagent@omca-local": true },
};
const OLD_MEMORY = `${ROOT}/.claude/agent-memory/oh-my-claudeagent-${Object.keys(RENAMES.agents)[0]}/MEMORY.md`;

test("every check that names a command offers it on a key of its own, which fills the prompt and never submits", async ($, on) => {
  const w = engine(on, world(on, { [OLD_MEMORY]: "- [a](a.md)\n" }, EVERY_PROMPT));
  const fills: string[] = [];
  on("prompt.fill", (_$, e) => (fills.push(e.text), { isFilled: true }));
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("desktop", WIDE));

  const offered = (await ui.findAll({ type: "Button" })).flatMap((found) => (found.key?.startsWith("prompt-") === true ? [[found.key, found.props["hotkey"]]] : []));
  expect(offered).toEqual([
    ["prompt-server", "m"],
    ["prompt-installs", "p"],
    ["prompt-style", "y"],
    ["prompt-agent", "g"],
    ["prompt-statusline", "s"],
    ["prompt-migrate", undefined],
  ]);
  expect((await hotkeys(ui)).filter((key) => key !== undefined)).toEqual(["1", "2", "3", "4", "5", "6", "r", "o", "m", "p", "y", "g", "s"]);
  for (const [key] of offered) await ui.press({ key: String(key) });
  expect(fills).toEqual(["/mcp", "/plugin", "/config", "/oh-my-claudeagent:omca-setup", "/oh-my-claudeagent:omca-setup", "/oh-my-claudeagent:omca-setup --migrate"]);
  expect(w.writes).toEqual([]);
  await ui.unmount();
});

test("two enabled copies, an effort override, question auto-continue and an old agent memory each add a problem with its full text", async ($, on) => {
  const settings = { ...structuredClone(USER), askUserQuestionTimeout: "10m", enabledPlugins: EVERY_PROMPT.enabledPlugins };
  const w = engine(on, world(on, { [OLD_MEMORY]: "- [a](a.md)\n" }, settings, { CLAUDE_CODE_EFFORT_LEVEL: "low", CLAUDE_AFK_TIMEOUT_MS: "300000" }));
  await $.command.run(run("doctor", 120));
  const drawn = screen(await doctorTab($)).join(" ").replace(/\s+/g, " ");

  for (const detail of [
    "oh-my-claudeagent is on from omca and omca-local; only the copy loaded first runs its hooks and mod",
    "CLAUDE_CODE_EFFORT_LEVEL low runs every agent at low, whatever it declares",
    "CLAUDE_AFK_TIMEOUT_MS 300000 answers an open question after 5 min idle, so a plan interview can settle on its defaults without you",
    "Agent memories or settings use agent names from the rename table; run /oh-my-claudeagent:omca-setup --migrate",
  ]) {
    expect(drawn).toContain(detail);
  }
  expect(w.writes).toEqual([]);
});

test("a problem's mark is in its level's tone, its name in bold and its level muted, and a working check's mark is in the ok tone", async ($, on) => {
  engine(on, world(on, { [STATUS_FILE]: SEEN }, structuredClone(USER)));
  await $.command.run(run("doctor", 120));
  const tree = await doctorTab($);
  const piece = (props: Record<string, unknown>, run: string) => ({ type: "Text", ...(Object.keys(props).length === 0 ? {} : { props }), children: [run] });
  const line = (...pieces: unknown[]) => ({ type: "Text", props: { wrap: "truncate-end" }, children: pieces });
  const body = nodeByKey(tree, "doctor-body");
  const units = childrenOf((childrenOf((childrenOf(body ?? { type: "" })[0] ?? { type: "" }) as never)[0] ?? { type: "" }) as never);

  expect(units.slice(0, 2)).toEqual([
    line(piece({ color: "warning" }, "! "), piece({ color: "text", weight: "semibold" }, "OMCA"), piece({ color: "inactive" }, "  worth a look")),
    line(piece({}, "  "), piece({}, "Could not read this mod's version from its manifest")),
  ]);
  const names = units.find((unit) => textOf(unit).startsWith("✓ Claude Code"));
  expect(childrenOf(isNode(names) ? names : { type: "" }).slice(0, 2)).toEqual([piece({ color: "success" }, "✓ "), piece({}, "Claude Code")]);
});

test("a diff from a settings.json indented with tabs draws spaces, so no row is wider than it measures", async ($, on) => {
  const text = `${JSON.stringify(USER, null, "\t")}\n`;
  const w = engine(on, world(on, { [POSIX.settings]: text }, structuredClone(USER)));
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));
  await ui.press({ key: "i" });

  expect(w.files.get(POSIX.settings)?.text).toContain('\n\t\t"refreshInterval": 5\n');
  const drawn = screen(await ui.drawn());
  expect(drawn).toContain('  +    "refreshInterval": 5');
  expect(drawn.filter((row) => row.includes("\t"))).toEqual([]);
  await ui.unmount();
});

test("the Options check reports the options the mod loaded with, whatever settings.json holds", { options: { showBand: false } }, async ($, on) => {
  const configs = { pluginConfigs: { "oh-my-claudeagent@omca": { options: { showBand: true } } } };
  engine(on, world(on, {}, configs));
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));

  await ui.press({ key: "o" });
  expect(screen(await ui.drawn())).toContain("✓ Options       showBand off");
  await ui.unmount();
});

test("the Output style check names the user's own style", async ($, on) => {
  engine(on, world(on, {}, { outputStyle: "Explanatory" }));
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("terminal", WIDE));
  await ui.press({ key: "o" });

  expect(screen(await ui.drawn())).toContain("✓ Output style  Your outputStyle Explanatory applies");
  await ui.unmount();
});

test("a question timeout set in project or local settings, which Claude Code ignores, adds no problem", async ($, on) => {
  const w = engine(on, world(on, {}, { ...structuredClone(USER), askUserQuestionTimeout: "60s" }));
  w.sources = { user: structuredClone(USER), flag: {}, policy: {}, project: { askUserQuestionTimeout: "5m" }, local: { askUserQuestionTimeout: "60s" } };
  await $.command.run(run("doctor", 120));
  const drawn = screen(await doctorTab($)).join("\n");

  expect(drawn).toContain("Task tools");
  expect(drawn).not.toContain("Questions");
});

test("the managed question timeout outranks the user's", async ($, on) => {
  const w = engine(on, world(on, {}, structuredClone(USER)));
  w.sources = { user: { ...structuredClone(USER), askUserQuestionTimeout: "5m" }, flag: {}, policy: { askUserQuestionTimeout: "10m" } };
  await $.command.run(run("doctor", 120));

  expect(screen(await doctorTab($)).join(" ").replace(/\s+/g, " ")).toContain(
    "askUserQuestionTimeout 10m answers an open question after 10 min idle, so a plan interview can settle on its defaults without you",
  );
});

test("a short pane keeps the verdict and the keys in view, and the arrows, the wheel and Home and End move what is between by rows", async ($, on) => {
  engine(on, world(on, {}, {}));
  const handed: number[] = [];
  on("ui.scroll", (_$, e) => (handed.push(e.by), {}));
  await $.command.run(run("doctor", 120));
  const all = screen(await doctorTab($, { columns: 120, rows: 50, placement: "dock" })).slice(3, -1);
  const ui = await $.ui.mount(pane("terminal", SHORT));
  const scroll = (by: number, pointer?: { column: number; row: number }) =>
    $.ui.scroll({ component: "Pane", requestId: "omca", offset: 0, by, bodyRows: 16, contentRows: 17, origin: { kind: "person" }, ...(pointer === undefined ? {} : { pointer }) });
  const window = async () => {
    const drawn = page(await ui.drawn());
    expect(drawn.slice(0, 3)).toEqual(["3 things need a look", `10 of 14 checks pass · checked at ${local(NOW_S)}`, " "]);
    const keys = drawn.indexOf(KEYS_CLOSED);
    // The keys are on the pane's last row: the verdict is three rows tall beside its mascot and reads as two.
    expect(keys).toBe(13);
    // A cue row is padded to the pane's width; a blank row stays one space.
    return drawn.slice(3, keys).map((row) => (row === " " ? row : row.trimEnd()));
  };
  const from = (offset: number) => [`↑ ${offset} more`, ...all.slice(offset, offset + 8), "↓ more · wheel to scroll"];
  const end = all.length - 9;

  expect(all.length).toBeGreaterThan(20);
  expect(await window()).toEqual([...all.slice(0, 9), "↓ more · wheel to scroll"]);
  await scroll(1);
  expect(await window()).toEqual(from(1));
  await scroll(3, { column: 10, row: 8 });
  expect(await window()).toEqual(from(4));
  await scroll(-3, { column: 10, row: 8 });
  expect(await window()).toEqual(from(1));
  await scroll(17);
  expect(await window()).toEqual([`↑ ${end} more`, ...all.slice(end)]);
  await scroll(1);
  expect(await window()).toEqual([`↑ ${end} more`, ...all.slice(end)]);
  await scroll(-17);
  expect(await window()).toEqual([...all.slice(0, 9), "↓ more · wheel to scroll"]);
  expect(handed).toEqual([]);
  await ui.unmount();
});

test("an inline pane keeps its keys inside its few rows, and names that more follows", async ($, on) => {
  engine(on, world(on, {}, {}));
  await $.command.run(run("doctor", 120));

  for (const [rows, bodyRows, isCued] of [[24, 7, true], [30, 8, true], [40, 11, true], [50, 12, true]] as const) {
    const drawn = page(await doctorTab($, { columns: 80, rows, placement: "inline" }));
    // The tab bar is the body's first row, so the page's own rows are one fewer.
    const inView = drawn.slice(0, bodyRows - 1);
    expect(inView.slice(0, 2), `${rows} rows`).toEqual(["3 things need a look", `10 of 14 checks pass · checked at ${local(NOW_S)}`]);
    expect(inView[2], `${rows} rows`).toBe(OMCA[0]);
    expect(inView.at(-1), `${rows} rows`).toBe(KEYS_CLOSED);
    expect(inView.at(-2)?.startsWith("↓ more · wheel to scroll"), `${rows} rows`).toBe(isCued);
  }
});

test("a page that fits leaves the arrows to the engine, and so does every other tab", async ($, on) => {
  engine(on, world(on, {}, {}));
  const handed: number[] = [];
  on("ui.scroll", (_$, e) => (handed.push(e.by), {}));
  await $.command.run(run("doctor", 120));
  const scroll = (by: number, bodyRows: number, contentRows: number) => $.ui.scroll({ component: "Pane", requestId: "omca", offset: 0, origin: { kind: "person" }, by, bodyRows, contentRows });
  const ui = await $.ui.mount(pane("terminal", { columns: 120, rows: 50, placement: "dock" }));

  await scroll(1, 46, 46);
  expect(handed).toEqual([1]);

  await ui.unmount();
  const small = await $.ui.mount(pane("terminal", SHORT));
  await small.press({ key: "1" });
  await scroll(2, 16, 40);
  expect(handed).toEqual([1, 2]);
  await small.unmount();
});

test("a remote surface draws every check under its keys, however short the pane, and its keys work", async ($, on) => {
  const w = engine(on, world(on, { [STATUS_FILE]: SEEN, [POSIX.settings]: USER_TEXT }, structuredClone(USER)));
  w.surfaces = ["desktop"];
  await $.command.run(run("doctor", 120));
  const ui = await $.ui.mount(pane("desktop", { columns: 120, rows: 8, placement: "dock" }));

  expect(screen(await ui.drawn()).slice(0, 4)).toEqual(["2 things need a look", status(12), KEYS_CLOSED, "! OMCA  worth a look"]);
  await ui.press({ key: "o" });
  const opened = screen(await ui.drawn());
  expect(opened.filter((row) => row.startsWith("✓ "))).toHaveLength(12);
  expect(opened.filter((row) => row.includes("more ·"))).toEqual([]);
  await ui.press({ key: "i" });
  expect(w.files.get(POSIX.settings)?.text).toBe(AFTER_TEXT);
  expect(screen(await ui.drawn())).toContain("✓ Added refreshInterval 5 to statusLine in");
  await ui.unmount();
});

test("every row fits at every size, docked and inline, on both surfaces, with problems, details and an applied fix drawn", async ($, on) => {
  const settings = { ...structuredClone(EVERY_PROMPT), statusLine: structuredClone(USER.statusLine) };
  const files = { [OLD_MEMORY]: "- [a](a.md)\n", [POSIX.settings]: `${JSON.stringify(settings, null, 2)}\n` };
  engine(on, world(on, files, settings));
  await $.command.run(run("doctor", 120));
  const fits = async () => {
    for (const size of SIZES) {
      for (const surface of ["terminal", "desktop"] as const) {
        const room = usableColumns(bodyColumns(size));
        const tree = await doctorTab($, size, surface);
        for (const child of topRows(tree).slice(1)) {
          expect(cellsAcross(child), `${size.columns} ${size.placement} ${surface}`).toBeLessThanOrEqual(room);
        }
      }
    }
  };

  await fits();
  const ui = await $.ui.mount(pane("terminal", WIDE));
  await ui.press({ key: "i" });
  await ui.press({ key: "o" });
  expect(screen(await ui.drawn())).toContain("✓ Added refreshInterval 5 to statusLine in");
  await ui.unmount();
  await fits();
});
