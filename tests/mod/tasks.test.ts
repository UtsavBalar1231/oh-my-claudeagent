import type { On } from "claude-code";
import { type Engine, expect, type Plugin } from "claude-code/testing";
import { displayWidth, usableColumns } from "../../src/core/ui-kit.ts";
import { joinPath } from "../../src/core/path.ts";
import { TASK_TOOLS_OFF } from "../../src/core/native-tasks.ts";
import { BUTTON_CHROME_CELLS } from "../../hooks/ui.ts";
import { test } from "./kit.ts";
import { bodyColumns, childrenOf, focusRequests, isAscii, isNode, LAYOUTS, LEDGER, local, nodeByKey, pane, POSIX, rows, run, SESSION, type Size, SIZES, spreadRows, textOf, usage, type World, world, write } from "./world.ts";

const DOCK: Size = { columns: 160, rows: 45, placement: "dock" };
const SHORT: Size = { columns: 160, rows: 16, placement: "dock" };
const HOME = POSIX.home;
const LIST = `${HOME}/.claude/tasks/${SESSION}`;

type Fields = { id: string; subject: string; status?: string; description?: string; owner?: string; blocks?: string[]; blockedBy?: string[]; metadata?: Record<string, unknown> };

const stored = ({ status = "pending", description = "", blocks = [], blockedBy = [], ...rest }: Fields) => JSON.stringify({ status, description, activeForm: "", blocks, blockedBy, ...rest });
const fileOf = (task: Fields, dir = LIST) => [`${dir}/${task.id}.json`, stored(task)] as const;
const filesOf = (...tasks: readonly Fields[]) => Object.fromEntries(tasks.map((task) => fileOf(task)));

const WORK: readonly Fields[] = [
  { id: "1", subject: "Map the auth flow", status: "completed", description: "Read the middleware." },
  { id: "2", subject: "Port the parser", status: "in_progress", owner: "executor", description: "Move it to the helper.\n\n- Keep the errors", blocks: ["3"], metadata: { files: ["src/parser.ts"], risk: "low" } },
  { id: "3", subject: "Add the migration", description: "Forward only.", blockedBy: ["2"] },
  { id: "4", subject: "Update the docs", description: "Cover the helper." },
];

const tasklist = () => ({ ...run(""), command: "tasklist" });

async function open($: Engine, size: Size = DOCK) {
  await $.command.run(tasklist());
  return $.ui.mount(pane("terminal", size));
}

type Tree = Parameters<typeof rows>[0];
type Drawn = { drawn: () => Promise<Tree> };

// The tab's own rows: the tab bar is left out, and in a tall pane the line under it and the blank row after.
function tabRows(tree: Tree): string[] {
  const all = spreadRows(tree).map((line) => line.trimEnd());
  return all.slice(/^[─━=-]+$/.test(all[1] ?? "") ? 3 : 1);
}
// Rows as they read: runs of spaces as two, a rule as one cell.
const norm = (line: string) => line.trimEnd().replace(/ {2,}/g, "  ").replace(/─+/g, "─");
const raw = async (ui: Drawn) => tabRows(await ui.drawn());
const shown = async (ui: Drawn) => (await raw(ui)).map(norm);
const text = async (ui: Drawn) => (await shown(ui)).join("\n");
const filled = (lines: readonly string[]) => lines.filter((line) => line !== "");
// The rows of the list's part that hold a task.
const listed = (lines: readonly string[]) => lines.filter((line) => /^[○◐⊗·✓◆] +\d+ {2}/.test(line));
const HEADING = /^(Now|Ready|Blocked|Later|Done)\b.*─$/;
// Desktop's rows are the whole pane's width; the terminal's lose one cell to the gutter.
const paneCells = (size: Size) => usableColumns(bodyColumns(size)) - 1;

// Another plugin's close reaches the pane's close feature with origin `plugin`; a test cannot raise the person's Esc.
const CLOSER: Plugin = {
  name: "closer",
  register(on) {
    on("command.run", { command: "close-omca" }, async ($) => {
      await $.ui.close({ id: "omca" });
      return { text: "" };
    });
  },
};

const closeRun = { ...run(""), command: "close-omca" };

test("/tasklist opens the OMCA pane on its Tasks tab, focused and closable by Esc", async ($, on) => {
  const w = world(on, filesOf(...WORK));
  expect(await $.command.run(tasklist())).toEqual({});
  expect(w.opened).toEqual([{ id: "omca", title: "OMCA", focus: true, closeOnEscape: true, backgroundColor: "transparent", rows: 12, columns: 56 }]);
  const ui = await $.ui.mount(pane("terminal", DOCK));
  expect((await shown(ui))[0]).toBe("1 of 4 done");
  await ui.unmount();
});

test("/tasklist asks for the full seat only with the full argument", async ($, on) => {
  const w = world(on, filesOf(...WORK));
  await $.command.run(tasklist());
  await $.command.run({ ...tasklist(), args: "full" });

  expect(w.opened.map((open) => (open as { placement?: string }).placement)).toEqual([undefined, "full"]);
});

test("a full task list draws every row it is given, an inline one folds at its clamp", async ($, on) => {
  const many = Array.from({ length: 14 }, (_, index): Fields => ({ id: String(index + 1), subject: `Task number ${index + 1}` }));
  world(on, filesOf(...many));
  await $.command.run(tasklist());
  const dock = pane("terminal", { columns: 120, rows: 40, placement: "dock" });
  const drawnAt = async (placement: "full" | "inline", bodyRows: number) => {
    const ui = await $.ui.mount({ ...dock, props: { ...dock.props, placement, scroll: { offset: 0, bodyRows } } });
    const lines = await shown(ui);
    await ui.unmount();
    return lines;
  };

  const full = await drawnAt("full", 38);
  expect(full.filter((line) => line.includes("Task number"))).toHaveLength(14);
  expect(full.some((line) => line.includes("more"))).toBe(false);
  const inline = await drawnAt("inline", 0);
  expect(inline.filter((line) => line.includes("Task number")).length).toBeLessThan(14);
  expect(inline.some((line) => /↓ \d+ more/.test(line))).toBe(true);
});

test("/tasklist says why when no surface is attached or the pane is not placed", async ($, on) => {
  const w = world(on);
  w.unplaced = "no-surface";
  expect(await $.command.run(tasklist())).toEqual({ text: "No surface is attached to this session, as under claude -p, so the OMCA pane is not drawn. Run /omca in a terminal or the Desktop app." });
  w.unplaced = "needs 144 columns, has 100";
  expect(await $.command.run(tasklist())).toEqual({ text: "The OMCA pane is open but not drawn yet: needs 144 columns, has 100" });
});

test("the Tasks tab is under key 2, its badge counting the run's done tasks", async ($, on) => {
  world(on, filesOf(...WORK));
  await $.command.run(run(""));
  const ui = await $.ui.mount(pane("terminal", DOCK));
  expect(rows(await ui.drawn())[0]).toContain("2 Tasks 1/4");
  expect(await ui.find({ key: "task-2" })).toBeUndefined();
  await ui.press({ key: "2" });
  expect((await shown(ui))[0]).toBe("1 of 4 done");
  expect(await ui.find({ key: "task-2" })).toBeDefined();
  await ui.unmount();
});

test("closing the pane stops its reads and forgets the open page and the folds", { plugins: [CLOSER] }, async ($, on) => {
  const w = world(on, filesOf(...WORK));
  const ui = await open($);
  await ui.press({ key: "d" });
  await ui.press({ key: "task-2" });
  expect(await text(ui)).toContain("◐ Running · executor");
  await ui.unmount();

  await $.command.run(closeRun);
  w.reads.length = 0;
  await w.clock.advance(4000);
  expect(w.reads).toEqual([]);

  const again = await open($);
  const lines = await shown(again);
  expect(lines).toContain("Done ✓ 1 ─");
  expect(lines).not.toContain("✓ 1  Map the auth flow");
  expect(lines.at(-1)).toStartWith("d: Show 1 done");
  await again.unmount();
});

test("the open pane reads the list every two seconds", { plugins: [CLOSER] }, async ($, on) => {
  const w = world(on, filesOf(...WORK));
  const ui = await open($);
  write(w, `${LIST}/4.json`, stored({ id: "4", subject: "Update the docs", status: "completed" }));
  await w.clock.advance(2000);
  await ui.redraw();
  expect(await text(ui)).toContain("2 of 4 done");
  await ui.unmount();
  await $.command.run(closeRun);
});

const GIVEN_UP: Fields = { id: "5", subject: "Call the vendor", metadata: { blocked: "vendor down" } };

test("the list runs Now, Ready, Blocked, Later then Done, the preview of the current task under it and the keys on the last row", async ($, on) => {
  world(on, filesOf(...WORK, GIVEN_UP));
  const ui = await open($);
  const lines = await shown(ui);
  expect(lines.slice(0, 24)).toEqual([
    "1 of 5 done",
    "",
    "▆▆▆▆▆▆▆▆ ▆▆▆▆▆▆▆▆ ▆▆▆▆▆▆▆▆ ▂▂▂▂▂▂▂▂  ▂▂▂▂▂▂▂▂",
    "",
    "Now ─",
    "◐ 2  Port the parser  executor",
    "",
    "Ready ─",
    "○ 4  Update the docs",
    "",
    "Blocked ─",
    "⊗ 5  Call the vendor",
    "  vendor down",
    "",
    "Later ─",
    "· 3  Add the migration  after 2",
    "",
    "Done ✓ 1 ─",
    "",
    "#2 ─ unlocks 3 ─",
    "Move it to the helper.",
    "",
    "- Keep the errors",
    "",
  ]);
  expect(lines.slice(24, 26)).toEqual(['files  ["src/parser.ts"]', "risk  low"]);
  expect(lines.at(-1)).toBe("d: Show 1 done  1 blocked · 1 running · 1 ready · 1 later");
  await ui.unmount();
});

test("a pane short of rows drops the blank rows around the bar first, then those between the groups, then windows the list", async ($, on) => {
  world(on, filesOf(...WORK));
  const drawnAt = async (height: number) => {
    const ui = await open($, { columns: 160, rows: height, placement: "dock" });
    const lines = await shown(ui);
    await ui.unmount();
    return lines;
  };
  const bar = "▆▆▆▆▆▆▆▆ ▆▆▆▆▆▆▆▆ ▂▂▂▂▂▂▂▂  ▂▂▂▂▂▂▂▂";
  const groups = ["Now ─", "◐ 2  Port the parser  executor", "", "Ready ─", "○ 4  Update the docs", "", "Later ─", "· 3  Add the migration  after 2", "", "Done ✓ 1 ─"];
  expect((await drawnAt(20)).slice(0, 14)).toEqual(["1 of 4 done", "", bar, "", ...groups]);
  expect((await drawnAt(18)).slice(0, 12)).toEqual(["1 of 4 done", bar, ...groups]);
  const compact = ["1 of 4 done", bar, ...groups.filter((line) => line !== "")];
  for (const height of [17, 15]) expect((await drawnAt(height)).slice(0, 9)).toEqual(compact);
  expect(filled(await drawnAt(14))).toEqual(["1 of 4 done", bar, "Now ─", "◐ 2  Port the parser  executor", "Ready ─", "○ 4  Update the docs", "↓ 1 more", "d: Show 1 done  1 running · 1 ready · 1 later"]);
});

test("the plan bar stands tall for done, running and blocked work and low for the rest, stages apart and the final task a flag", async ($, on) => {
  world(
    on,
    filesOf(
      { id: "1", subject: "Map", status: "completed" },
      { id: "2", subject: "Port", status: "in_progress", blockedBy: ["1"] },
      { id: "3", subject: "Call", blockedBy: ["1"], metadata: { blocked: "vendor down" } },
      { id: "4", subject: "Lint", blockedBy: ["1"] },
      { id: "5", subject: "Docs", blockedBy: ["2"] },
      { id: "6", subject: "Verify", blockedBy: ["5"], metadata: { final: true } },
    ),
  );
  const ui = await open($);
  expect((await raw(ui))[2]).toBe("▆▆▆▆▆▆▆▆  ▆▆▆▆▆▆▆▆ ▆▆▆▆▆▆▆▆ ▂▂▂▂▂▂▂▂  ▂▂▂▂▂▂▂▂  ◆");
  const segments = (await ui.findAll({ type: "Text" })).filter((found) => /^(▆+|▂+|◆)$/.test(String(found.children?.[0])));
  expect(segments.slice(0, 6).map((found) => [String(found.children?.[0]).charAt(0), found.props["color"]])).toEqual([
    ["▆", "success"],
    ["▆", "claude"],
    ["▆", "error"],
    ["▂", "permission"],
    ["▂", "subtle"],
    ["◆", "planMode"],
  ]);
  await ui.unmount();
});

const RUN = { run: "auth-rewrite" };

test("the head row names the run on the left and its count on the right", async ($, on) => {
  world(on, filesOf({ id: "1", subject: "Port", metadata: RUN }, { id: "2", subject: "Docs", status: "completed", metadata: RUN }));
  const ui = await open($);
  const head = (await raw(ui))[0] ?? "";
  expect(head).toStartWith("auth-rewrite ");
  expect(head).toEndWith(" 1 of 2 done");
  expect(displayWidth(head)).toBe(paneCells(DOCK));
  await ui.unmount();
});

test("a list with no run names none", async ($, on) => {
  world(on, filesOf({ id: "1", subject: "Port" }));
  const plain = await open($);
  expect((await raw(plain))[0]).toBe("0 of 1 done");
  await plain.unmount();
});

test("a long run name wraps to two rows and keeps its count whole at the narrowest size", async ($, on) => {
  world(on, filesOf({ id: "1", subject: "Port", metadata: { run: "r".repeat(300) } }));
  const size: Size = { columns: 80, rows: 40, placement: "inline" };
  const ui = await open($, size);
  const head = (await raw(ui)).slice(0, 3);
  expect(head[0]).toMatch(/^r+$/);
  expect(head[1]).toMatch(/^r+…$/);
  expect(head[2]).toEndWith("0 of 1 done");
  for (const line of head) expect(displayWidth(line)).toBeLessThanOrEqual(paneCells(size));
  await ui.unmount();
});

test("a task closed as blocked sits under Blocked whatever its status, with why on its own row, and its page says it whole", async ($, on) => {
  const why = `the vendor API is down until ${"next ".repeat(30)}week`;
  world(on, filesOf({ id: "1", subject: "Call the vendor", status: "in_progress", owner: "executor", metadata: { blocked: why } }, { id: "2", subject: "Ship" }));
  const ui = await open($);
  const lines = await shown(ui);
  expect(lines[0]).toBe("0 of 2 done");
  expect(lines.at(-1)).toBe("1 blocked · 1 ready");
  const at = lines.indexOf("Blocked ─");
  expect(lines[at + 1]).toBe("⊗ 1  Call the vendor");
  expect(lines[at + 2]).toMatch(/^ {2}the vendor API is down until next .*…$/);
  expect(lines).not.toContain("Now ─");
  await ui.press({ key: "task-1" });
  const page = await raw(ui);
  expect(page).toContain("⊗ Blocked · executor");
  expect(page.join(" ").replace(/ +/g, " ")).toContain(why.replace(/ +/g, " "));
  await ui.unmount();
});

test("a task completed with a blocked reason still sits under Blocked and counts as blocked, not done", async ($, on) => {
  world(on, filesOf({ id: "1", subject: "Call the vendor", status: "completed", metadata: { run: "auth-rewrite", blocked: "the vendor API is down" } }, { id: "2", subject: "Ship", status: "completed", metadata: { run: "auth-rewrite" } }));
  const ui = await open($);
  const lines = await shown(ui);
  expect(lines[0]).toBe("auth-rewrite  1 of 2 done");
  expect(lines.at(-1)).toBe("d: Show 1 done  1 blocked");
  const at = lines.indexOf("Blocked ─");
  expect(lines[at + 1]).toBe("⊗ 1  Call the vendor");
  expect(lines[at + 2]).toBe("  the vendor API is down");
  expect(lines.indexOf("Done ✓ 1 ─")).toBeGreaterThan(at);
  await ui.unmount();
});

test("the final task sits last under Later with the final mark and says it is last, a waiting task naming every blocker", async ($, on) => {
  world(
    on,
    filesOf(
      { id: "1", subject: "Port", status: "in_progress", owner: "executor" },
      { id: "2", subject: "Verify", blockedBy: ["1", "3", "4"], metadata: { final: true } },
      { id: "3", subject: "Docs", blockedBy: ["1", "4"] },
      { id: "4", subject: "Tag" },
    ),
  );
  const ui = await open($);
  const lines = await shown(ui);
  const at = lines.indexOf("Later ─");
  expect(lines.slice(at + 1, at + 3)).toEqual(["· 3  Docs  after 1, 4", "◆ 2  Verify  last"]);
  await ui.unmount();
});

test("a waiting task whose blockers do not fit names the first and how many more, leaving out the finished ones", async ($, on) => {
  const open8 = Array.from({ length: 8 }, (_, index): Fields => ({ id: String(index + 10), subject: `Part ${index + 1}` }));
  world(
    on,
    filesOf(
      { id: "1", subject: "Map", status: "completed" },
      ...open8,
      { id: "20", subject: "Docs", blockedBy: ["1", ...open8.map((task) => task.id)] },
      { id: "21", subject: "Notes", blockedBy: ["1", "10", "11"] },
    ),
  );
  const ui = await open($);
  const lines = await shown(ui);
  expect(lines).toContain("· 20  Docs  after 10 +7");
  expect(lines).toContain("· 21  Notes  after 10, 11");
  await ui.unmount();
});

test("a secret in a subject, owner, brief, blocked reason or run name is masked in the list, the preview and the page", async ($, on) => {
  const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
  const metadata = { run: `r-${secret}` };
  world(
    on,
    filesOf(
      { id: "1", subject: `Rotate ${secret}`, status: "in_progress", owner: secret, description: `Use ${secret}.`, metadata: { ...metadata, note: secret } },
      { id: "2", subject: "Call", metadata: { ...metadata, blocked: `token ${secret} refused` } },
      { id: "3", subject: "Ship", blockedBy: ["1"], metadata },
    ),
  );
  const ui = await open($);
  const list = await ui.drawn();
  expect(JSON.stringify(list)).not.toContain(secret);
  expect(await text(ui)).toContain("Use ‹masked›.");
  expect(await text(ui)).toContain("note  ‹masked›");
  expect(await text(ui)).toContain("token ‹masked› refused");
  for (const key of ["task-1", "task-3"]) {
    await ui.press({ key });
    expect(JSON.stringify(await ui.drawn())).not.toContain(secret);
    expect(await text(ui)).toContain("‹masked›");
    await ui.press({ key: "b" });
  }
  await ui.unmount();
});


test("Enter opens a task's page: its state, what it unlocks before its brief and details, and b goes back to that row", async ($, on) => {
  const w = world(on, filesOf(...WORK));
  const ui = await open($);
  await ui.press({ key: "task-2" });
  const lines = await shown(ui);
  expect(filled(lines)).toEqual([
    "#2 Port the parser",
    "◐ Running · executor",
    "Unlocks ─",
    "· #3  Add the migration",
    "Brief ─",
    "Move it to the helper.",
    "- Keep the errors",
    'files  ["src/parser.ts"]',
    "risk  low",
    "b: Back  n: Next  p: Previous  1 of 4",
  ]);
  await ui.press({ key: "b" });
  expect(await ui.find({ key: "task-2" })).toBeDefined();
  await w.clock.settle();
  expect(focusRequests(w.logs).at(-1)).toBe("task-2");
  await ui.unmount();
});

test("a page counts the open tasks it waits for and says which blocker is not on the list", async ($, on) => {
  world(on, filesOf({ id: "1", subject: "Map", status: "completed" }, { id: "2", subject: "Port" }, { id: "3", subject: "Docs", blockedBy: ["1", "2", "9"] }));
  const ui = await open($);
  await ui.press({ key: "task-3" });
  const lines = await shown(ui);
  const at = lines.indexOf("Waits for ─ 1 open ─");
  expect(lines.slice(at + 1, at + 4)).toEqual(["✓ #1  Map", "○ #2  Port", "· #9  not on the list"]);
  expect(await ui.find({ key: "link-3-9" })).toBeUndefined();
  await ui.unmount();
});

test("a brief longer than its page scrolls under the head, and another page opens at its top", async ($, on) => {
  const long = Array.from({ length: 60 }, (_, index) => `line ${index + 1}`).join("\n\n");
  world(on, filesOf({ id: "1", subject: "Long", description: long }, { id: "2", subject: "Next", description: long }));
  const ui = await open($);
  await ui.press({ key: "task-1" });
  const before = await shown(ui);
  expect(before).toContain("line 1");
  expect(before).not.toContain("line 60");
  const { bodyRows } = pane("terminal", DOCK).props.scroll;
  await $.ui.scroll({ component: "Pane", requestId: "omca", offset: 0, by: bodyRows + 1, bodyRows, contentRows: bodyRows + 1, origin: { kind: "person" } });
  const end = await shown(ui);
  expect(end.slice(0, 2)).toEqual(["#1 Long", "○ Ready"]);
  expect(end).toContain("line 60");
  expect(end).not.toContain("line 1");
  await ui.press({ key: "n" });
  expect(await shown(ui)).toContain("line 1");
  await ui.unmount();
});

test("the record of a finished list stays after Claude Code deletes its files", async ($, on) => {
  const w = world(on, filesOf(...WORK));
  on("tool.call", () => ({ result: {} }) as never);
  const ui = await open($);
  const done = WORK.map((task) => ({ ...task, status: "completed" }));
  for (const task of done) write(w, `${LIST}/${task.id}.json`, stored(task));
  await $.tool.call({ tool: "TaskUpdate", taskId: "4", status: "completed" });
  expect(await text(ui)).toContain("4 of 4 done");
  for (const task of done) w.files.delete(`${LIST}/${task.id}.json`);
  await $.tool.call({ tool: "TaskUpdate", taskId: "9" });
  const lines = await shown(ui);
  expect(lines).toContain("Finished. Claude Code cleared its list; the record stays here.");
  expect(lines).toContain("✓ 4  Update the docs");
  expect(lines).toContain("4 of 4 done");
  await ui.unmount();
});

test("a task deleted on purpose leaves the record, and a new list joins the finished one", async ($, on) => {
  const w = world(on, filesOf({ id: "1", subject: "First", status: "completed" }, { id: "2", subject: "Second", status: "completed" }));
  on("tool.call", () => ({ result: {} }) as never);
  const ui = await open($);
  w.files.delete(`${LIST}/1.json`);
  w.files.delete(`${LIST}/2.json`);
  write(w, `${LIST}/3.json`, stored({ id: "3", subject: "Third" }));
  await $.tool.call({ tool: "TaskUpdate", taskId: "1", status: "deleted" });
  const lines = await text(ui);
  expect(lines).toContain("1 of 2 done");
  expect(lines).toContain("Done ✓ 1");
  expect(lines).toContain("○ 3  Third");
  expect(lines).not.toContain("First");
  expect(lines).not.toContain("cleared its list");
  await ui.unmount();
});

test("a session moved to another list, as by /resume, keeps none of the old list's finished tasks", async ($, on) => {
  let moved: string | undefined;
  on("env.get", { name: "CLAUDE_CODE_TASK_LIST_ID" }, (_$, e, next) => (moved === undefined ? next(e) : { value: moved }));
  world(on, { ...filesOf({ id: "2", subject: "Old work", status: "completed" }), ...Object.fromEntries([fileOf({ id: "1", subject: "New work" }, `${HOME}/.claude/tasks/other-list`)]) });
  on("turn.complete", (_$, e) => ({ text: e.answer }));
  const turn = (turnId: string) => $.turn.complete({ answer: "Done.", durationMs: 1000, isAborted: false, turnId, reason: "answer", usage: usage(10, 5) });
  await turn("t-1");
  moved = "other-list";
  await turn("t-2");
  const ui = await open($);
  const lines = await text(ui);
  expect(lines).toContain("○ 1  New work");
  expect(lines).toContain("0 of 1 done");
  expect(lines).not.toContain("Done ✓");
  await ui.unmount();
});

test("a task Claude Code keeps to itself and a file that is not a task stay out of the list", async ($, on) => {
  world(on, { ...filesOf({ id: "1", subject: "Hidden", metadata: { _internal: true } }, { id: "2", subject: "Shown" }), [`${LIST}/3.json`]: "not json", [`${LIST}/.lock`]: "" });
  const ui = await open($);
  const lines = await text(ui);
  expect(lines).toContain("0 of 1 done");
  expect(lines).toContain("○ 2  Shown");
  expect(lines).not.toContain("Hidden");
  await ui.unmount();
});

test("CLAUDE_CODE_TASK_LIST_ID names the list, cut to the characters Claude Code allows", async ($, on) => {
  world(on, Object.fromEntries([fileOf({ id: "1", subject: "Shared" }, `${HOME}/.claude/tasks/my-plan-1`)]), {}, { CLAUDE_CODE_TASK_LIST_ID: "my plan/1" });
  const ui = await open($);
  expect(await text(ui)).toContain("○ 1  Shared");
  await ui.unmount();
});

for (const layout of LAYOUTS) {
  test(`the session's list is read under the config directory on ${layout.name}`, async ($, on) => {
    world(on, { [joinPath(layout.platform, layout.home, ".claude", "tasks", SESSION, "1.json")]: stored({ id: "1", subject: "Found it" }) }, {}, {}, layout);
    const ui = await open($);
    expect(await text(ui)).toContain("○ 1  Found it");
    await ui.unmount();
  });
}

test("without a home or config directory the pane names what is missing rather than reading forever", async ($, on) => {
  const w = world(on, {}, {}, {}, { ...POSIX, env: {} });
  const ui = await open($);
  const said = (await raw(ui)).join(" ");
  expect(said).toContain("None of HOME, USERPROFILE or CLAUDE_CONFIG_DIR is set");
  expect(said).not.toContain("Reading the task list");
  expect(w.lists).toEqual([]);
  await ui.unmount();
});

test("a turn's end reads the list, so tasks finished and deleted while the pane was closed are still listed", async ($, on) => {
  const w = world(on, filesOf(...WORK));
  on("turn.complete", (_$, e) => ({ text: e.answer }));
  const done = WORK.map((task) => ({ ...task, status: "completed" }));
  for (const task of done) write(w, `${LIST}/${task.id}.json`, stored(task));
  await $.turn.complete({ answer: "Done.", durationMs: 1000, isAborted: false, turnId: "t-1", reason: "answer", usage: usage(10, 5) });
  for (const task of done) w.files.delete(`${LIST}/${task.id}.json`);
  const ui = await open($);
  const lines = await text(ui);
  expect(lines).toContain("4 of 4 done");
  expect(lines).toContain("✓ 4  Update the docs");
  expect(lines).not.toContain("No tasks yet.");
  await ui.unmount();
});

test("an empty list says so and reads no files", async ($, on) => {
  const w = world(on);
  const ui = await open($);
  expect(filled(await raw(ui))).toEqual(["No tasks yet.", "Claude adds tasks here when it plans multi-step work."]);
  await ui.unmount();
  expect(w.lists).not.toContain(LIST);
});

test("without the task tools the pane says OMCA requires them and what keeps them off", async ($, on) => {
  const w = world(on);
  w.tools = ["Bash", "Read"];
  const ui = await open($);
  expect(filled(await raw(ui))).toEqual([TASK_TOOLS_OFF]);
  await ui.unmount();
});

const many = (count: number): Fields[] => Array.from({ length: count }, (_, index) => ({ id: String(index + 1), subject: `Step ${index + 1}`, description: `About step ${index + 1}.` }));

const SCROLL = { component: "Pane", requestId: "omca", offset: 0, origin: { kind: "person" } } as const;
const BODY = pane("terminal", SHORT).props.scroll.bodyRows;
const key = ($: Engine, by: number) => $.ui.scroll({ ...SCROLL, by, bodyRows: BODY, contentRows: BODY + 1 });
// Twenty tasks, the seventh to the twelfth waiting on the first.
const LONG: readonly Fields[] = many(20).map((task, index) => (index >= 6 && index < 12 ? { ...task, blockedBy: ["1"] } : task));

test("a list too long for the pane windows it: cues count tasks, Down carries the window, and no heading is left alone at the bottom", async ($, on) => {
  const w = world(on, filesOf(...LONG));
  on("ui.scroll", () => ({}));
  const ui = await open($, SHORT);
  const first = await shown(ui);
  expect(listed(first)).toEqual(["○  1  Step 1", "○  2  Step 2", "○  3  Step 3", "○  4  Step 4", "○  5  Step 5", "○  6  Step 6"]);
  expect(first).toContain("↓ 14 more");
  expect(first.some((line) => line.startsWith("↑"))).toBe(false);
  expect(first).not.toContain("#1 ─");
  expect(filled(first).at(-1)).toBe("14 ready · 6 later");
  for (let press = 0; press < 40; press += 1) {
    await key($, 1);
    const above = filled(await shown(ui)).slice(0, -1);
    expect(above.at(-1)).not.toMatch(HEADING);
    if (above.at(-1)?.startsWith("↓") === true) expect(above.at(-2)).not.toMatch(HEADING);
  }
  const end = await shown(ui);
  expect(listed(end).at(-1)).toBe("· 12  Step 12  after 1");
  expect(end).toContain("↑ 14 more");
  expect(end.some((line) => line.startsWith("↓"))).toBe(false);
  await w.clock.settle();
  expect(focusRequests(w.logs).at(-1)).toBe("task-12");
  await ui.unmount();
});

test("Home, End and the page keys move the window over the list, and the cursor with it", async ($, on) => {
  const w = world(on, filesOf(...LONG));
  on("ui.scroll", () => ({}));
  const ui = await open($, SHORT);
  const at = async (by: number) => {
    await key($, by);
    await w.clock.settle();
    return { rows: listed(await shown(ui)), cursor: focusRequests(w.logs).at(-1) };
  };
  // A page is one row less than the body, counted in tasks.
  const paged = await at(BODY);
  expect([paged.cursor, paged.rows.at(-1)]).toEqual(["task-17", "○ 17  Step 17"]);
  const end = await at(BODY + 1);
  expect([end.cursor, end.rows.at(-1)]).toEqual(["task-12", "· 12  Step 12  after 1"]);
  expect((await at(-BODY)).cursor).toBe("task-15");
  const home = await at(-(BODY + 1));
  expect([home.cursor, home.rows[0]]).toEqual(["task-1", "○  1  Step 1"]);
  await ui.unmount();
});

test("the wheel moves the window a row and leaves the cursor, and does nothing to it off the list", async ($, on) => {
  const w = world(on, filesOf(...LONG));
  on("ui.scroll", () => ({}));
  const ui = await open($, SHORT);
  const wheel = (by: number, row: number) => $.ui.scroll({ ...SCROLL, by, bodyRows: BODY, contentRows: BODY + 1, pointer: { column: 8, row } });
  // The tab bar, the count and the plan bar stand above the list.
  await wheel(1, 1);
  expect(listed(await shown(ui))[0]).toBe("○  1  Step 1");
  await wheel(1, 3);
  await wheel(1, 3);
  const lines = await shown(ui);
  expect(listed(lines)[0]).toBe("○  2  Step 2");
  expect(lines).toContain("↑ 1 more");
  await w.clock.settle();
  expect(focusRequests(w.logs)).toEqual([]);
  await ui.unmount();
});

test("a scroll while another tab is open leaves the task list's window where it is", async ($, on) => {
  world(on, filesOf(...LONG));
  on("ui.scroll", () => ({}));
  const ui = await open($, SHORT);
  const before = await shown(ui);
  await ui.press({ key: "4" });
  await key($, BODY + 1);
  await ui.press({ key: "2" });
  expect(await shown(ui)).toEqual(before);
  await ui.unmount();
});

test("opening a fold in a windowed list carries the window to what opened, and closing it leaves the cursor out of the fold", async ($, on) => {
  const older: Fields[] = ["21", "22", "23"].map((id) => ({ id, subject: `Older ${id}`, status: "completed", metadata: { run: "old" } }));
  const w = world(on, filesOf(...LONG.map((task) => ({ ...task, metadata: { run: "new" } })), ...older));
  on("ui.scroll", () => ({}));
  const ui = await open($, SHORT);
  await key($, BODY + 1);
  await ui.press({ key: "fold-run-old" });
  await w.clock.settle();
  expect(listed(await shown(ui)).slice(-3)).toEqual(["✓ 21  Older 21", "✓ 22  Older 22", "✓ 23  Older 23"]);
  expect(focusRequests(w.logs).at(-1)).toBe("task-21");
  await ui.press({ key: "fold-run-old" });
  const closed = await shown(ui);
  expect(closed.join("\n")).not.toContain("Older");
  expect(closed).toContain("old 3 done ─ show ─");
  await ui.unmount();
});

test("the arrows go past the last task to the folds, so a short pane reaches every one", async ($, on) => {
  const w = world(on, filesOf(...LONG.map((task) => ({ ...task, metadata: { run: "new" } })), { id: "21", subject: "Loose end" }));
  on("ui.scroll", () => ({}));
  const ui = await open($, SHORT);
  expect((await shown(ui)).join("\n")).not.toContain("Other tasks");
  await key($, BODY + 1);
  await w.clock.settle();
  expect(await shown(ui)).toContain("Other tasks 1 open ─ show ─");
  expect(focusRequests(w.logs).at(-1)).toBe("fold-run-");
  await key($, -1);
  await w.clock.settle();
  expect(focusRequests(w.logs).at(-1)).toStartWith("task-");
  await ui.unmount();
});

test("a pane too short for one item with its cue still draws a task", async ($, on) => {
  world(on, filesOf(...many(6)));
  const ui = await open($, { columns: 160, rows: 7, placement: "dock" });
  expect(listed(await shown(ui))).toEqual(["○ 1  Step 1"]);
  await ui.unmount();
});

test("the preview under the list follows the row that takes the focus", async ($, on) => {
  world(on, filesOf(...WORK));
  const ui = await open($);
  expect(await shown(ui)).toContain("#2 ─ unlocks 3 ─");
  await $.ui.focus({ component: "Pane", requestId: "omca", element: "task-4", origin: { kind: "person" } });
  await ui.redraw();
  const lines = await shown(ui);
  expect(lines).not.toContain("#2 ─ unlocks 3 ─");
  expect(lines.slice(lines.indexOf("#4 ─") + 1, lines.indexOf("#4 ─") + 2)).toEqual(["Cover the helper."]);
  await ui.unmount();
});

test("the preview takes only rows the list leaves, and a longer brief says there is more", async ($, on) => {
  world(on, filesOf(...WORK));
  const drawnAt = async (height: number) => {
    const ui = await open($, { columns: 160, rows: height, placement: "dock" });
    const lines = await shown(ui);
    await ui.unmount();
    return lines;
  };
  expect(await drawnAt(27)).not.toContain("#2 ─ unlocks 3 ─");
  const lines = await drawnAt(28);
  const at = lines.indexOf("#2 ─ unlocks 3 ─");
  expect(lines.slice(at + 1, at + 4)).toEqual(["Move it to the helper.", "", "↓ more · wheel to scroll"]);
});

test("a brief that only repeats the title draws no preview", async ($, on) => {
  world(on, filesOf({ id: "1", subject: "Port", description: "Port" }, { id: "2", subject: "Docs" }));
  const ui = await open($);
  expect((await shown(ui)).some((line) => line.startsWith("#"))).toBe(false);
  await ui.unmount();
});

test("a task with no brief draws no preview under the list and no Brief section on its page", async ($, on) => {
  world(on, filesOf({ id: "1", subject: "Port" }, { id: "2", subject: "Docs", description: "  \n" }));
  const ui = await open($);
  expect((await shown(ui)).some((line) => line.startsWith("#"))).toBe(false);
  await ui.press({ key: "task-1" });
  expect(filled(await shown(ui))).toEqual(["#1 Port", "○ Ready", "b: Back  n: Next  p: Previous  1 of 2"]);
  await ui.unmount();
});

const AGENT_TYPE = "oh-my-claudeagent:executor";

function agentsEngine(on: On): void {
  let spawned = 0;
  on("agent.spawn", () => ({ model: "claude-sonnet-5-5", agentId: `a-${++spawned}` }));
  on("turn.step", async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: "", toolUses: [{ name: "Read", input: { file_path: "/work/src/parser.ts" } }], stopReason: "tool_use", usage: usage(1200, 300) };
  });
  on("tool.call", () => ({ result: {} }) as never);
  on("turn.complete", (_$, e) => ({ text: e.answer }));
}

// The agent is listed as well as spawned, so the pane's next read does not take it as gone.
async function spawn($: Engine, w: World, description: string, prompt: string): Promise<void> {
  const id = `a-${w.agents.length + 1}`;
  w.agents.push({ id, description, type: AGENT_TYPE, status: "running" });
  await $.agent.spawn({ tool_use_id: `toolu_${id}`, prompt, description, subagentType: AGENT_TYPE, provider: { plugin: "oh-my-claudeagent", tier: "user" }, parentModel: "claude-opus-5-5", background: true, fork: false });
}

const call = ($: Engine, tool: "Read" | "Bash", tool_use_id: string) => $.tool.call({ tool, tool_use_id, agentId: "a-1", file_path: "/work/src/parser.ts", command: "bun test" } as never);

const AT_WORK: readonly Fields[] = [
  { id: "1", subject: "Port the parser", status: "in_progress" },
  { id: "2", subject: "Write the docs", status: "in_progress" },
  { id: "3", subject: "Tag the release", status: "in_progress" },
  { id: "4", subject: "Ship it" },
];

test("a running task carries its agent's trace under its row, found by the subject it was described or briefed with, until the agent ends", async ($, on) => {
  const w = world(on, filesOf(...AT_WORK));
  agentsEngine(on);
  await spawn($, w, "Port the parser", "Go.");
  await spawn($, w, "docs writer", "Your task: Write the docs for the helper.");
  await spawn($, w, "Ship it", "Ship it.");
  const ui = await open($);
  await w.clock.advance(30_000);
  await call($, "Bash", "t-1");
  await w.clock.advance(30_000);
  await ui.redraw();
  const lines = await raw(ui);
  const under = (row: string) => lines[lines.findIndex((line) => norm(line) === row) + 1];
  expect(under("◐ 1  Port the parser")).toBe(`     ${"▁".repeat(15)}▆${"▁".repeat(14)}`);
  expect(under("◐ 2  Write the docs")).toBe(`     ${"▁".repeat(30)}`);
  expect(norm(under("◐ 3  Tag the release") ?? "?")).toBe("");
  expect(norm(under("○ 4  Ship it") ?? "?")).toBe("");

  const step = $.turn.step({ turnId: "t-a-1", index: 0, model: "claude-sonnet-5-5", effort: "high", messageCount: 1, agentId: "a-1" });
  for (let next = await step.next(); next.done !== true; next = await step.next());
  await ui.redraw();
  const stepped = await raw(ui);
  expect(stepped[stepped.findIndex((line) => norm(line) === "◐ 1  Port the parser") + 1]).toBe(`     ${"▁".repeat(15)}▆${"▁".repeat(14)}  Read src/parser.ts`);

  await $.turn.complete({ answer: "done", durationMs: 1000, isAborted: false, turnId: "t-a-1", reason: "answer", agentId: "a-1" });
  await ui.redraw();
  const after = await raw(ui);
  expect(after[after.findIndex((line) => norm(line) === "◐ 1  Port the parser") + 1]).toMatch(/^◐ 2 /);
  await ui.unmount();
});

test("a screen reader gets no plan bar, and an agent's calls in words instead of its trace", async ($, on) => {
  on("session.info", () => ({ value: { transcriptPath: "", isScreenReader: true } as never }));
  const w = world(on, filesOf(...AT_WORK));
  agentsEngine(on);
  await spawn($, w, "Port the parser", "Go.");
  await call($, "Read", "t-1");
  await call($, "Bash", "t-2");
  const ui = await open($);
  const lines = await shown(ui);
  expect(filled(lines).slice(0, 4)).toEqual(["0 of 4 done", "Now ─", "◐ 1  Port the parser", "  executor: 1 read, 1 command"]);
  expect(lines.join("\n")).not.toMatch(/[▁▂▆]/);
  await ui.unmount();
});

test("every row fits the pane at every size, the list with its agent traces and the page", async ($, on) => {
  const w = world(
    on,
    filesOf(
      ...WORK,
      { id: "5", subject: "A subject long enough to run past every width the pane is ever drawn at, with 日本語 in it too", status: "in_progress", owner: "a-very-long-owner-name-for-the-aside", description: "D".repeat(300), blocks: ["7"] },
      { id: "6", subject: "Given up", metadata: { blocked: "B".repeat(300), run: "R".repeat(300) } },
      { id: "7", subject: "Final check", blockedBy: ["2", "3", "4", "5"], metadata: { final: true, run: "R".repeat(300), note: "N".repeat(300) } },
    ),
  );
  agentsEngine(on);
  on("ui.scroll", () => ({}));
  await spawn($, w, "Port the parser", "Go.");
  const step = $.turn.step({ turnId: "t-a-1", index: 0, model: "claude-sonnet-5-5", effort: "high", messageCount: 1, agentId: "a-1" });
  for (let next = await step.next(); next.done !== true; next = await step.next());
  const fits = async (ui: Drawn, size: Size) => {
    for (const line of await raw(ui)) expect(displayWidth(line)).toBeLessThanOrEqual(paneCells(size));
  };
  // The tasks in no run, except the running ones, fold under the run with work left.
  const dock = await open($);
  await dock.press({ key: "fold-run-" });
  await dock.unmount();
  let traced = 0;
  for (const size of SIZES) {
    const ui = await open($, size);
    const { bodyRows } = pane("terminal", size).props.scroll;
    const end = (by: number) => $.ui.scroll({ component: "Pane", requestId: "omca", offset: 0, by, bodyRows, contentRows: Math.abs(by), origin: { kind: "person" } });
    const check = async () => {
      await fits(ui, size);
      traced += (await raw(ui)).some((line) => line.includes("Read")) ? 1 : 0;
    };
    await check();
    await end(bodyRows + 1);
    await check();
    await end(-(bodyRows + 1));
    await ui.unmount();
  }
  expect(traced).toBeGreaterThan(0);

  const list = await open($);
  await list.press({ key: "task-7" });
  await list.unmount();
  for (const size of SIZES) {
    const page = await open($, size);
    expect((await raw(page))[0]).toStartWith("#7 Final check");
    await fits(page, size);
    await page.unmount();
  }
});

test("a remote surface draws every task of a hundred waiting on one, under Desktop's size cap", async ($, on) => {
  const w = world(on, filesOf(...many(100).map((task, index) => (index === 0 ? task : { ...task, blockedBy: ["1"] }))));
  w.surfaces = ["desktop"];
  await $.command.run(tasklist());
  const ui = await $.ui.mount(pane("desktop", DOCK));
  const tree = await ui.drawn();
  for (let n = 1; n <= 100; n += 1) expect(nodeByKey(tree, `task-${n}`)).toBeDefined();
  expect(textOf(tree)).not.toContain("more than Claude Desktop draws");
  await ui.unmount();
});

async function openOn($: Engine, w: ReturnType<typeof world>, surface: "desktop" | "vscode") {
  w.surfaces = [surface];
  await $.command.run(tasklist());
  return $.ui.mount(pane(surface, DOCK));
}

const isMonoText = (child: unknown) => isNode(child) && child.type === "Text" && child.props?.["mono"] === true;

test("desktop draws each task, link and fold as one Button of monospaced Text, labelled for its action and inside its padding", async ($, on) => {
  const w = world(on, filesOf(...WORK));
  const ui = await openOn($, w, "desktop");
  const cells = usableColumns(bodyColumns(DOCK)) - BUTTON_CHROME_CELLS;
  const list = await ui.drawn();
  for (const key of ["task-2", "task-3", "task-4", "fold-done"]) expect(displayWidth(textOf(nodeByKey(list, key)))).toBe(cells);
  expect(textOf(list)).not.toContain("unlocks 3");
  const row = nodeByKey(list, "task-2");
  expect([row?.type, row?.props?.["label"]]).toEqual(["Button", "Port the parser"]);
  expect(childrenOf(row ?? { type: "Button" }).every(isMonoText)).toBe(true);
  expect(norm(textOf(row))).toBe("◐ 2  Port the parser  executor");
  const fold = nodeByKey(await ui.drawn(), "fold-done");
  expect([fold?.type, fold?.props?.["label"]]).toEqual(["Button", "Show done"]);
  expect(norm(textOf(fold))).toBe("Done ✓ 1 ─ show ─");
  await ui.press({ key: "fold-done" });
  expect(norm(textOf(nodeByKey(await ui.drawn(), "task-1")))).toBe("✓ 1  Map the auth flow");

  await ui.press({ key: "task-2" });
  const link = nodeByKey(await ui.drawn(), "link-2-3");
  expect(link?.type).toBe("Button");
  expect(displayWidth(textOf(link))).toBe(cells);
  expect(childrenOf(link ?? { type: "Button" }).every(isMonoText)).toBe(true);
  await ui.press({ key: "link-2-3" });
  expect(textOf(await ui.drawn())).toContain("Add the migration");
  expect(nodeByKey(await ui.drawn(), "link-3-2")).toBeDefined();
  await ui.unmount();
});

test("VS Code draws only a Button's label, so a task row keeps a label Button between its text", async ($, on) => {
  const w = world(on, filesOf(...WORK));
  const ui = await openOn($, w, "vscode");
  const tree = await ui.drawn();
  const row = nodeByKey(tree, "task-2");
  expect([row?.type, row?.props?.["label"], childrenOf(row ?? { type: "Button" })]).toEqual(["Button", "Port the parser", []]);
  expect(textOf(nodeByKey(tree, "line-task-2"))).toContain("executor");
  const fold = nodeByKey(tree, "fold-done");
  expect([fold?.props?.["label"], childrenOf(fold ?? { type: "Button" })]).toEqual(["Show done", []]);
  await ui.press({ key: "task-2" });
  expect(nodeByKey(await ui.drawn(), "link-2-3")?.props?.["label"]).toBe("Add the migration");
  await ui.unmount();
});

test("Done folds into one rule row with its count, and d or its row shows and hides it", async ($, on) => {
  world(on, filesOf(...WORK, { id: "5", subject: "Pick the library", status: "completed" }));
  const ui = await open($);
  expect(await shown(ui)).toContain("Done ✓ 2 ─");
  expect((await shown(ui)).at(-1)).toStartWith("d: Show 2 done");
  expect(await text(ui)).not.toContain("Map the auth flow");
  await ui.press({ key: "d" });
  const opened = await shown(ui);
  const at = opened.indexOf("Done ✓ 2 ─");
  expect(opened.slice(at + 1, at + 3)).toEqual(["✓ 1  Map the auth flow", "✓ 5  Pick the library"]);
  expect(opened.at(-1)).toStartWith("d: Hide done");
  await ui.press({ key: "fold-done" });
  expect(await text(ui)).not.toContain("Map the auth flow");
  await ui.unmount();
});

test("a list with nothing left but done tasks draws them under an open Done rule with no key for it", async ($, on) => {
  world(on, filesOf({ id: "1", subject: "Map", status: "completed" }, { id: "2", subject: "Port", status: "completed" }));
  const ui = await open($);
  const lines = await shown(ui);
  const at = lines.indexOf("Done ✓ 2 ─");
  expect(lines.slice(at + 1, at + 3)).toEqual(["✓ 1  Map", "✓ 2  Port"]);
  expect(lines.some((line) => line.includes("Show") || line.includes("Hide"))).toBe(false);
  expect(await ui.find({ key: "d" })).toBeUndefined();
  await ui.unmount();
});

test("the run with work left is drawn in full, and every other run and the tasks in none fold to one row each", async ($, on) => {
  world(
    on,
    filesOf(
      { id: "1", subject: "Old port", status: "completed", metadata: { run: "old" } },
      { id: "2", subject: "Old docs", status: "completed", metadata: { run: "old" } },
      { id: "3", subject: "New port", status: "in_progress", metadata: RUN },
      { id: "4", subject: "Loose end" },
    ),
  );
  const ui = await open($);
  const lines = await shown(ui);
  expect(lines[0]).toBe("auth-rewrite  0 of 1 done");
  expect(lines).toContain("old 2 done ─ show ─");
  expect(lines).toContain("Other tasks 1 open ─ show ─");
  expect(lines.join("\n")).not.toContain("Old port");
  await ui.press({ key: "fold-run-old" });
  const opened = await shown(ui);
  expect(opened).toContain("old 2 done ─ hide ─");
  expect(opened).toContain("✓ 1  Old port");
  await ui.unmount();
});

test("every task in progress shows under Now whatever its run, and a fold says what it holds", async ($, on) => {
  world(
    on,
    filesOf(
      { id: "1", subject: "Write the document", status: "in_progress", metadata: RUN },
      { id: "2", subject: "Test matrix", blockedBy: ["1"], metadata: RUN },
      { id: "3", subject: "Fix the port", status: "in_progress" },
      { id: "4", subject: "Boot order", status: "in_progress", owner: "executor" },
      { id: "5", subject: "Idle check" },
      { id: "6", subject: "Idle report", blockedBy: ["5"] },
      { id: "7", subject: "Given up", metadata: { blocked: "no board" } },
      { id: "8", subject: "Old fix", status: "completed" },
      { id: "9", subject: "Next door", status: "in_progress", metadata: { run: "beside" } },
    ),
  );
  const ui = await open($);
  const lines = filled(await shown(ui));
  expect(lines[0]).toBe("auth-rewrite  0 of 2 done");
  expect(lines.slice(lines.indexOf("Now ─"), lines.indexOf("Now ─") + 8)).toEqual([
    "Now ─",
    "◐ 1  Write the document",
    "◐ 3  Fix the port  other",
    "◐ 4  Boot order  executor",
    "◐ 9  Next door  beside",
    "Later ─",
    "· 2  Test matrix  after 1",
    "Other tasks 1 blocked · 2 running · 2 open · 1 done ─ show ─",
  ]);
  expect(lines.at(-1)).toContain("4 running · 1 later");
  expect(lines.join("\n")).not.toContain("beside 1");

  await ui.press({ key: "fold-run-" });
  const opened = await shown(ui);
  expect(opened.filter((line) => line.includes("Fix the port"))).toHaveLength(1);
  expect(opened).toContain("○ 5  Idle check");

  await ui.press({ key: "task-4" });
  await ui.press({ key: "n" });
  expect((await shown(ui))[0]).toBe("#9 Next door");
  await ui.press({ key: "n" });
  expect((await shown(ui))[0]).toBe("#2 Test matrix");
  await ui.unmount();
});

test("a page's links open the task they name, n and p step through the list's order, and b goes back to the row last shown", async ($, on) => {
  const w = world(on, filesOf(...WORK));
  const ui = await open($);
  await ui.press({ key: "task-2" });
  await ui.press({ key: "link-2-3" });
  expect((await shown(ui))[0]).toBe("#3 Add the migration");
  expect(await shown(ui)).toContain("◐ #2  Port the parser");
  await ui.press({ key: "p" });
  expect((await shown(ui))[0]).toBe("#4 Update the docs");
  await ui.press({ key: "n" });
  await ui.press({ key: "n" });
  expect((await shown(ui))[0]).toBe("#1 Map the auth flow");
  expect((await shown(ui)).at(-1)).toEndWith("4 of 4");
  expect((await ui.find({ key: "n" }))?.props["dimColor"]).toBe(true);
  expect((await ui.find({ key: "p" }))?.props["dimColor"]).toBeUndefined();
  await ui.press({ key: "b" });
  expect(await shown(ui)).toContain("✓ 1  Map the auth flow");
  await w.clock.settle();
  expect(focusRequests(w.logs).at(-1)).toBe("task-1");
  await ui.unmount();
});

const FINAL_RUN: readonly Fields[] = [
  { id: "1", subject: "Port", status: "completed", metadata: RUN },
  { id: "2", subject: "Verify", blockedBy: ["1"], metadata: { ...RUN, final: true } },
];

const verdict = (taskId: string, exitCode: number, snippet: string, stamp: Record<string, string> = { run: RUN.run, task_list: SESSION }) => ({ type: "final_verification", command: "just ci", exit_code: exitCode, output_snippet: snippet, timestamp: "2026-11-07T10:05:00Z", task_id: taskId, ...stamp });

test("the final task's page shows the newest verdict naming it, read from the ledger as the page opens", async ($, on) => {
  world(on, { ...filesOf(...FINAL_RUN), [LEDGER]: JSON.stringify({ entries: [verdict("2", 1, "2 failed"), verdict("9", 0, "other run"), verdict("2", 0, "all 412 passed\nmore"), verdict("2", 1, "another list", { run: RUN.run, task_list: ".omca/state/tasks" })] }) });
  const ui = await open($);
  await ui.press({ key: "task-2" });
  const lines = await shown(ui);
  expect(lines[1]).toBe("◆ Ready · final");
  const at = lines.indexOf("Verdict ─");
  expect(lines.slice(at + 1, at + 3)).toEqual([`✓ Passed · exit 0 · ${local("2026-11-07T10:05:00Z")}`, "all 412 passed"]);
  expect(at).toBeLessThan(lines.indexOf("Waits for ─"));
  await ui.unmount();
});

test("a final task no verdict names says so, and a verdict for its id on another list or in another run does not name it", async ($, on) => {
  world(on, { ...filesOf(...FINAL_RUN), [LEDGER]: JSON.stringify({ entries: [verdict("2", 0, "other list", { run: RUN.run, task_list: "omca-other-1a2b3c4d" }), verdict("2", 0, "other run", { run: "earlier", task_list: SESSION })] }) });
  const ui = await open($);
  await ui.press({ key: "task-2" });
  expect(await shown(ui)).toContain("No verdict names #2 yet");
  await ui.unmount();
});

test("the final task's page says why the ledger cannot be read", async ($, on) => {
  world(on, { ...filesOf(...FINAL_RUN), [LEDGER]: "not json" });
  const ui = await open($);
  await ui.press({ key: "task-2" });
  const lines = await shown(ui);
  const why = lines.slice(lines.indexOf("Verdict ─") + 1, lines.indexOf("Waits for ─")).join(" ").replace(/ +/g, " ").trim();
  expect(why).toBe("Could not read .omca/evidence/verification-evidence.json: it is not valid JSON");
  await ui.unmount();
});

test("the ASCII tier draws the list and a page in ASCII alone", async ($, on) => {
  world(on, filesOf(...WORK, { id: "5", subject: "Call", metadata: { blocked: "vendor down" } }, { id: "6", subject: "Verify", blockedBy: ["2", "3"], metadata: { final: true } }), {}, { OMCA_GLYPHS: "ascii" });
  const ui = await open($);
  const lines = await raw(ui);
  for (const line of spreadRows(await ui.drawn())) expect(isAscii(line.trimEnd())).toBe(true);
  expect(lines[2]).toBe("######## >>>>>>>> xxxxxxxx ========  ........  =");
  expect(lines.map((line) => line.replace(/ {2,}/g, "  "))).toContain("= 6  Verify  last");
  await ui.press({ key: "task-3" });
  for (const line of spreadRows(await ui.drawn())) expect(isAscii(line.trimEnd())).toBe(true);
  await ui.unmount();
});

const SHORT_DOCK: Size = { columns: 160, rows: 30, placement: "dock" };

test("arrows step through a list that fits while the preview under it holds more than it shows, and each task's brief opens at its top", async ($, on) => {
  const long = (name: string) => Array.from({ length: 60 }, (_, n) => `${name} line ${n}.`).join("\n\n");
  const w = world(on, filesOf(...["1", "2", "3"].map((id) => ({ id, subject: `Task ${id}`, description: long(`T${id}`) }))));
  on("ui.scroll", () => ({}));
  const ui = await open($, SHORT_DOCK);
  await key($, 1);
  await key($, 1);
  await w.clock.settle();
  expect(focusRequests(w.logs)).toEqual(["task-1", "task-2"]);
  const lines = await shown(ui);
  expect(lines.some((line) => line.startsWith("#2 "))).toBe(true);
  expect(lines).toContain("T2 line 0.");
  await ui.unmount();
});

test("a desktop drawing of the same pane leaves the terminal's window and its arrows alone", async ($, on) => {
  const w = world(on, filesOf(...Array.from({ length: 30 }, (_, n) => ({ id: String(n + 1), subject: `Step ${n + 1}` }))));
  w.surfaces = ["terminal", "desktop"];
  on("ui.scroll", () => ({}));
  const ui = await open($, SHORT_DOCK);
  for (let n = 0; n < 25; n += 1) await key($, 1);
  await w.clock.settle();
  const before = await shown(ui);
  const desk = await $.ui.mount(pane("desktop", { columns: 160, rows: 40, placement: "dock" }));
  await desk.drawn();
  await ui.redraw();
  expect(await shown(ui)).toEqual(before);
  await desk.redraw();
  await key($, 1);
  await w.clock.settle();
  expect(focusRequests(w.logs).at(-1)).toBe("task-26");
  await desk.unmount();
  await ui.unmount();
});
