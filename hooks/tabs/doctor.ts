import type { RenderElement } from "claude-code";
import type { Fix } from "../../src/core/doctor-checks.ts";
import { tildePath } from "../../src/core/path.ts";
import { clockOf, displayWidth, fitEnd, KEYS, padEnd, wrapText } from "../../src/core/ui-kit.ts";
import { fitPieces, levelMark, type Piece, piecesWidth, type ThemeKey, TONE_KEYS } from "../../src/core/visual.ts";
import * as doctor from "../doctor.ts";
import { fillPrompt, type Host, type State } from "../host.ts";
import type { Subcommand } from "../omca-router.ts";
import { boxOf, keyOf, show } from "../mascot-player.ts";
import { blanks, keyButton, noticeRow, open, type TabView, type View, wrapAt } from "../pane.ts";
import type { Unit } from "../regions.ts";
import { type Key, Keys, label, muted, Page, Section, spaced, spaces } from "../rows.ts";
import { boxSize, Line } from "../ui.ts";

type Check = State["doctor"]["checks"][number];
type Applied = NonNullable<State["doctor"]["applied"]>;

const INDENT = 2;
const NAME_GAP = 3;
const GAP = 2;
const VERDICT_ROWS = 3;
const MASCOT_FROM_ROWS = 14;
const MIN_TITLE = 24;
const FIXER = "oh-my-claudeagent:build-fixer";
const BODY = "doctor-body";
const WORDS: Readonly<Record<Check["level"], string>> = { ok: "works", warn: "worth a look", fail: "broken", info: "for your information" };
// One key per check that names a command to run; r, i and o are taken, and digits switch tabs.
const PROMPT_KEYS: Readonly<Record<string, string>> = { server: "m", style: "y", agent: "g", statusline: "s", installs: "p" };
const PASSING_KEY = "o";
const DIFF_ROWS = 16;
const SEVERITY: Readonly<Record<Check["level"], number>> = { fail: 0, warn: 1, info: 2, ok: 3 };
const FIXES: Readonly<Record<Fix, { key: string; label: string; done: string }>> = {
  "add-refresh-interval": { key: "i", label: "Add refreshInterval 5", done: "Added refreshInterval 5 to statusLine in" },
};

let isPassingShown = false;

export const command: Subcommand = async (host, e, _args, isFull) => {
  isPassingShown = false;
  const answer = await open(host, e, "doctor", isFull);
  await doctor.run(host);
  return answer;
};

const line = (view: View, pieces: readonly Piece[]): Unit => ({ element: Line(view.kit, fitPieces(pieces, view.width, view.g.ellipsis)), rows: 1 });

/** A check that needs a look: its mark and name, what it found in full, then the key that mends it. */
function problemUnits(host: Host, view: View, check: Check): Unit[] {
  const { kit, width, g } = view;
  const { glyph, color } = levelMark(check.level, g);
  const { fix, prompt } = check;
  const actions = [
    ...(fix === undefined ? [] : [keyButton(view, FIXES[fix].key, FIXES[fix].label, () => doctor.fix(host, fix))]),
    ...(prompt === undefined
      ? []
      : [
          kit.Button({
            key: `prompt-${check.id}`,
            ...(PROMPT_KEYS[check.id] === undefined ? {} : { hotkey: PROMPT_KEYS[check.id] }),
            label: fitEnd(`Use ${prompt}`, Math.max(1, width - INDENT - displayWidth("x: ")), g.ellipsis),
            plain: true,
            onPress: view.press(() => fillPrompt(host, prompt)),
          }),
        ]),
  ];
  return [
    line(view, [{ text: `${glyph} `, color }, label(check.label), muted(`  ${WORDS[check.level]}`)]),
    ...wrapText(check.detail, width - INDENT).map((text) => line(view, [spaces(INDENT), { text }])),
    ...actions.map((action, index) => ({ element: kit.Box({ key: `action-${check.id}-${index}`, flexDirection: "row", children: [kit.Text({ children: [" ".repeat(INDENT)] }), action] }), rows: 1 })),
  ];
}

// The checks that pass, named on as few rows as they take, or each with its detail once unfolded.
function passingUnits(view: View, passes: readonly Check[]): Unit[] {
  const { g, width } = view;
  if (passes.length === 0) return [];
  const { glyph, color } = levelMark("ok", g);
  const heading: Unit = { element: Section(view, "Working", String(passes.length)), rows: 1 };
  if (!isPassingShown) {
    const names = passes.map((check): Piece[] => [{ text: `${glyph} `, color }, { text: check.label }]);
    return [heading, ...wrapAt(names, width, NAME_GAP, piecesWidth).map((row) => line(view, row.flatMap((name, at) => [...(at === 0 ? [] : [spaces(NAME_GAP)]), ...name])))];
  }
  const cells = Math.max(...passes.map((check) => displayWidth(check.label)));
  return [heading, ...passes.map((check) => line(view, [{ text: `${glyph} `, color }, { text: padEnd(check.label, cells + 2) }, muted(check.detail)]))];
}

function diffColor(line: string, index: number): { color?: ThemeKey; dimColor?: boolean } {
  if (index < 2 || line.startsWith("@@")) return { dimColor: true };
  if (line.startsWith("+")) return { color: TONE_KEYS.ok };
  if (line.startsWith("-")) return { color: TONE_KEYS.fail };
  return {};
}

/** What a fix just changed: the file, its backup and the diff. */
function appliedUnits(view: View, applied: Applied): Unit[] {
  const { g, width, kit } = view;
  const lines = applied.diff.split("\n");
  const shown = lines.slice(0, DIFF_ROWS);
  const { glyph, color } = levelMark("ok", g);
  const said = (text: string, isMuted: boolean) => wrapText(text, width - INDENT).map((row): Unit => line(view, [spaces(INDENT), isMuted ? muted(row) : { text: row }]));
  return [
    line(view, [{ text: `${glyph} `, color }, label(FIXES[applied.fix].done)]),
    ...said(tildePath(view.platform, applied.path, view.home), false),
    ...said(`Backup: ${tildePath(view.platform, applied.backupPath, view.home)}`, true),
    ...shown.map((text, index): Unit => ({ element: kit.Text({ ...diffColor(text, index), children: [`  ${fitEnd(text.replaceAll("\t", "  "), width - INDENT, g.ellipsis)}`] }), rows: 1 })),
    ...(lines.length > shown.length ? [line(view, [spaces(INDENT), muted(`${g.ellipsis} ${lines.length - shown.length} more diff lines`)])] : []),
  ];
}

/** The verdict on the whole setup, beside a mascot that wears it. */
function verdict(host: Host, view: View, checks: readonly Check[], status: string): { element: RenderElement; rows: number } {
  const { kit, g, width } = view;
  const count = (level: Check["level"]) => checks.filter((check) => check.level === level).length;
  const [failed, warned] = [count("fail"), count("warn")];
  const title = failed > 0 ? `${failed} ${failed === 1 ? "thing is" : "things are"} broken` : warned > 0 ? `${warned} ${warned === 1 ? "thing needs" : "things need"} a look` : "Everything works";
  const state = failed > 0 ? "failed" : warned > 0 ? "working" : "done";
  const box = boxOf(VERDICT_ROWS);
  const { columns, rows } = boxSize(box);
  const hasRoom = view.rows >= MASCOT_FROM_ROWS && width - columns - GAP >= MIN_TITLE;
  const mascot = hasRoom ? kit.mascot(FIXER, state, keyOf("doctor"), 0, box) : null;
  show(host, kit, mascot === null ? [] : [{ id: "doctor", type: FIXER, state, box }]);
  const room = mascot === null ? width : width - columns - GAP;
  const words = [Line(kit, fitPieces([label(title)], room, g.ellipsis)), Line(kit, fitPieces([muted(status)], room, g.ellipsis))];
  if (mascot === null) return { element: kit.Box({ flexDirection: "column", children: words }), rows: words.length };
  return { element: kit.Box({ key: "verdict", flexDirection: "row", columnGap: GAP, children: [kit.Box({ width: columns, flexShrink: 0, children: [mascot] }), kit.Box({ flexDirection: "column", width: room, children: words })] }), rows };
}

export const view: TabView = async (host, view) => {
  const state = (await host.state.doctor.get()).value;
  const run: Key = {
    hotkey: KEYS.reload,
    label: "Run again",
    work: () => {
      isPassingShown = false;
      return doctor.run(host);
    },
  };
  const words = { loading: "Running the checks", empty: "The checks have not run in this session." };
  const alone = (key: Key) => Keys(view, "doctor-keys", [key]);
  if (state === undefined) return [noticeRow(view, { kind: "empty" }, words), alone({ ...run, label: "Run the checks" })];
  if (state.checks.length === 0) {
    if (state.isRunning) return [noticeRow(view, { kind: "loading" }, words)];
    if (state.error !== null) return [noticeRow(view, { kind: "error", reason: state.error }, words), alone(run)];
    return [noticeRow(view, { kind: "empty" }, words), alone({ ...run, label: "Run the checks" })];
  }
  const { g, width } = view;
  const passes = state.checks.filter((check) => check.level === "ok");
  const problems = state.checks.filter((check) => check.level !== "ok").toSorted((a, b) => SEVERITY[a.level] - SEVERITY[b.level]);
  const status = state.isRunning ? `Checking again${g.ellipsis}` : `${passes.length} of ${state.checks.length} checks pass ${g.dot} checked at ${clockOf(state.ranAt)}`;
  const head = verdict(host, view, state.checks, status);
  const error = state.error === null ? [] : wrapText(`${g.cross} ${state.error}`, width).map((text) => line(view, [{ text, color: TONE_KEYS.fail }]));
  const toggle: Key = {
    hotkey: PASSING_KEY,
    label: isPassingShown ? "Hide details" : "Show what works",
    short: "Details",
    work: () => {
      isPassingShown = !isPassingShown;
      host.ui.invalidate();
    },
  };
  return Page(view, {
    key: BODY,
    head: [head.element, ...blanks(view, view.rows >= MASCOT_FROM_ROWS ? 1 : 0)],
    headRows: head.rows + (view.rows >= MASCOT_FROM_ROWS ? 1 : 0),
    units: spaced(view, [error, state.applied === null ? [] : appliedUnits(view, state.applied), ...problems.map((check) => problemUnits(host, view, check)), passingUnits(view, passes)]),
    keys: [Keys(view, "doctor-keys", [run, ...(passes.length === 0 ? [] : [toggle])])],
  });
};
