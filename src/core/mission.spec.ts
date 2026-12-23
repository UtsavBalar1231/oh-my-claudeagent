import { describe, expect, test } from "bun:test";
import {
  doingNow,
  endedWith,
  finishedRow,
  firstLine,
  hasUsage,
  type Lane,
  type LaneLook,
  lastLine,
  ordered,
  QUIET_MS,
  shellLanguage,
  shortModel,
  stateWord,
  statusMark,
  toolDetail,
  toolLabel,
} from "./mission.ts";
import { displayWidth, glyphs } from "./ui-kit.ts";
import type { Piece } from "./visual.ts";

const G = glyphs("unicode");
const HOME = "/home/u";
const START = 1_790_000_000_000;

const lane = (fields: Partial<Lane> = {}): Lane => ({
  id: "a-1",
  type: "oh-my-claudeagent:executor",
  description: "Fix the heading parser",
  model: "claude-sonnet-5-5",
  effort: "high",
  startedAt: START,
  endedAt: null,
  inputTokens: 3200,
  outputTokens: 1300,
  costUsd: 0.04,
  status: "running",
  prompt: "Fix the heading parser.",
  calls: 4,
  tool: { name: "Bash", detail: "bun test src/parser.spec.ts" },
  output: "Found the heading rule.",
  result: "",
  ...fields,
});

const look = (width: number, fields: Partial<LaneLook> = {}): LaneLook => ({ width, g: G, now: START + 66_000, ...fields });

const text = (pieces: readonly Piece[]): string => pieces.map((piece) => piece.text).join("");

test("an MCP tool is labelled by its own name", () => {
  expect(toolLabel("mcp__plugin_oh-my-claudeagent_omca__evidence_log")).toBe("evidence_log");
  expect(toolLabel("Bash")).toBe("Bash");
});

describe("toolDetail", () => {
  test("names what each tool works on, a path under the root relative to it", () => {
    expect(toolDetail("Bash", { command: "just test\n  --verbose" }, "/work")).toBe("just test --verbose");
    expect(toolDetail("Read", { file_path: "/work/src/parser.ts" }, "/work")).toBe("src/parser.ts");
    expect(toolDetail("Read", { file_path: "/work/src/parser.ts" }, "/work/")).toBe("src/parser.ts");
    expect(toolDetail("LSP", { operation: "hover", filePath: "/work/src/parser.ts", line: 1, character: 1 }, "/work")).toBe("src/parser.ts");
    expect(toolDetail("Monitor", { description: "ci", timeout_ms: 1000, command: "tail -f ci.log" }, "/work")).toBe("tail -f ci.log");
    expect(toolDetail("Edit", { file_path: "/elsewhere/x.ts" }, "/work")).toBe("/elsewhere/x.ts");
    expect(toolDetail("Write", { file_path: "C:\\work\\a.ts" }, "C:\\work")).toBe("a.ts");
    expect(toolDetail("Grep", { pattern: "heading" }, "/work")).toBe("heading");
    expect(toolDetail("Agent", { description: "Map the router" }, "/work")).toBe("Map the router");
    expect(toolDetail("WebSearch", { query: "bun test" }, "/work")).toBe("bun test");
  });

  test("a tool with no known field, or input of the wrong shape, has none", () => {
    expect(toolDetail("TodoWrite", { todos: [] }, "/work")).toBe("");
    expect(toolDetail("Bash", "just test", "/work")).toBe("");
    expect(toolDetail("Bash", { command: 42 }, "/work")).toBe("");
  });
});

test("firstLine and lastLine skip blank lines and fold whitespace", () => {
  expect(firstLine("\n\n  Fixed the\tparser.\nRan the tests.\n")).toBe("Fixed the parser.");
  expect(lastLine("Fixed the parser.\nRan  the tests.\n\n")).toBe("Ran the tests.");
  expect(firstLine("")).toBe("");
  expect(lastLine(" \n ")).toBe("");
});

const made = (tool: string, summary: string, after: number, durationMs: number | null, ok: boolean | null = true) => ({ tool, summary, ok, durationMs, at: START + after });
const under = (tool: string, summary: string, after: number) => made(tool, summary, after, null, null);

describe("doingNow", () => {
  const doing = (calls: Parameters<typeof doingNow>[1], at: number, status: Lane["status"] = "running") => doingNow({ status, startedAt: START }, calls, START + at, HOME, G.mask);
  const said = (...args: Parameters<typeof doing>) => text(doing(...args).pieces);

  test("a call under way says what kind it is and what it works on, since it began", () => {
    expect(doing([under("Read", "src/parser.ts", 1_000)], 5_000)).toEqual({
      pieces: [{ text: "reading", color: "claude" }, { text: " src/parser.ts" }],
      since: START + 1_000,
    });
    expect(said([under("Edit", "src/parser.ts", 0)], 0)).toBe("editing src/parser.ts");
    expect(said([under("Write", "a.ts", 0)], 0)).toBe("editing a.ts");
    expect(said([under("Bash", "just test", 0)], 0)).toBe("running just test");
    expect(said([under("Grep", "heading", 0)], 0)).toBe("reading heading");
  });

  test("a call with nothing to name says its tool, an MCP one by its own name", () => {
    expect(said([under("TodoWrite", "", 0)], 0)).toBe("reading TodoWrite");
    expect(said([under("mcp__plugin_oh-my-claudeagent_omca__evidence_log", "", 0)], 0)).toBe("reading evidence_log");
    expect(said([under("mcp__a__b", "mcp__a__b", 0)], 0)).toBe("reading b");
    // A command that is its tool's own name is still the command.
    expect(said([under("Bash", "Bash", 0)], 0)).toBe("running Bash");
  });

  test("the newest call under way wins over one that began earlier and over finished ones", () => {
    const calls = [made("Bash", "just lint", 0, 100), under("Read", "a.ts", 200), under("Edit", "b.ts", 300)];
    expect(said(calls, 400)).toBe("editing b.ts");
  });

  test("a long command is never called quiet", () => {
    expect(said([under("Bash", "just ci", 0)], QUIET_MS * 10)).toBe("running just ci");
  });

  test("a secret is masked and the home path shortened", () => {
    expect(said([under("Bash", "curl -H 'Authorization: Bearer FAKE.not-a-real-token.0000' /home/u/x", 0)], 0)).toBe("running curl -H 'Authorization: Bearer ‹masked›' ~/x");
  });

  test("between calls it is starting before the first and thinking after it", () => {
    expect(doing([], 1_000)).toEqual({ pieces: [{ text: "starting", color: "inactive" }], since: null });
    expect(doing([made("Read", "a.ts", 0, 100)], 1_000)).toEqual({ pieces: [{ text: "thinking", color: "inactive" }], since: null });
  });

  test("two minutes with no call reads as quiet, counted from the last call's end, or the start", () => {
    expect(said([], QUIET_MS - 1)).toBe("starting");
    expect(doing([], QUIET_MS)).toEqual({ pieces: [{ text: "quiet for 2m00s", color: "warning" }], since: null });
    const calls = [made("Read", "a.ts", 10_000, 5_000)];
    expect(said(calls, 15_000 + QUIET_MS - 1)).toBe("thinking");
    expect(said(calls, 15_000 + QUIET_MS + 3_000)).toBe("quiet for 2m03s");
    // A call recorded without its start gives no end to count from, so the agent's own start counts.
    expect(said([{ tool: "Read", summary: "a.ts", ok: true, durationMs: 5 }], QUIET_MS)).toBe("quiet for 2m00s");
  });

  test("waiting, idle and pending agents say so whatever their calls", () => {
    const calls = [under("Bash", "just test", 0)];
    const muted = (words: string) => ({ pieces: [{ text: words, color: "inactive" as const }], since: null });
    expect(doing(calls, QUIET_MS, "waiting")).toEqual(muted("waiting for work it started"));
    expect(doing(calls, QUIET_MS, "idle")).toEqual(muted("idle until it gets a message"));
    expect(doing(calls, QUIET_MS, "pending")).toEqual(muted("starting"));
  });
});

describe("endedWith", () => {
  const ended = (fields: Partial<Lane>) => endedWith(lane({ endedAt: START, status: "answer", ...fields }), G, HOME);

  test("a done agent says its result after its mark, markdown drawn, secrets masked and the home path shortened", () => {
    expect(ended({ result: "Fixed **all** of /home/u/x." })).toEqual([
      { text: "✓ ", color: "success" },
      { text: "Fixed ", color: "inactive" },
      { text: "all", color: "inactive", bold: true },
      { text: " of ~/x.", color: "inactive" },
    ]);
    expect(text(ended({ result: "Rotated token=s3cr3t-value." }))).toBe("✓ Rotated token=‹masked›");
  });

  test("any other ending says its word before what the agent said", () => {
    expect(text(ended({ status: "error", result: "It broke." }))).toBe("✗ failed · It broke.");
    expect(text(ended({ status: "aborted", result: "Half done." }))).toBe("! stopped · Half done.");
    expect(text(ended({ status: "refusal", result: "Cannot help." }))).toBe("! refused · Cannot help.");
  });

  test("an agent that said nothing reads as its ending's word alone", () => {
    expect((["answer", "aborted", "refusal", "error", "gone"] as const).map((status) => text(ended({ status, result: "" })))).toEqual([
      "✓ done",
      "! stopped",
      "! refused",
      "✗ failed",
      "○ ended",
    ]);
  });
});

test("an agent's state reads running or as how it ended", () => {
  expect((["running", "idle", "waiting", "pending", "answer", "aborted", "refusal", "error", "gone"] as const).map((status) => stateWord(lane({ status })))).toEqual([
    "running",
    "idle",
    "waiting",
    "pending",
    "done",
    "stopped",
    "refused",
    "failed",
    "ended",
  ]);
});

test("usage is reported once any token is", () => {
  expect(hasUsage(lane({ inputTokens: 0, outputTokens: 0 }))).toBe(false);
  expect(hasUsage(lane({ inputTokens: 0, outputTokens: 1 }))).toBe(true);
  expect(hasUsage(lane({ inputTokens: 1, outputTokens: 0 }))).toBe(true);
});

test("a model is named without its claude- prefix and date suffix", () => {
  expect(shortModel("claude-sonnet-5-5-20260101")).toBe("sonnet-5-5");
  expect(shortModel("us.anthropic.claude-opus-5-5")).toBe("us.anthropic.claude-opus-5-5");
});

test("only the tools that run a shell command have a highlighter language", () => {
  expect(["Bash", "Monitor", "PowerShell", "Read", "constructor"].map(shellLanguage)).toEqual(["bash", "bash", "powershell", undefined, undefined]);
});

describe("finishedRow", () => {
  const done = (fields: Partial<Lane>) => lane({ endedAt: START + 66_000, status: "answer", result: "Fixed the parser.", description: "", ...fields });

  test("one dim line: status glyph in its tone, the type, the result, and how long it ran", () => {
    expect(finishedRow(done({}), look(51), HOME)).toEqual([
      { text: "✓ ", color: "success" },
      { text: "executor · Fixed the parser.             ", color: "inactive" },
      { text: "   1m06s", color: "inactive" },
    ]);
  });

  test("the task follows the type and the result takes the cells the task leaves, after a dot", () => {
    const row = (width: number, fields: Partial<Lane> = {}) => text(finishedRow(done({ description: "Fix the heading parser", ...fields }), look(width), HOME));
    expect(row(80)).toBe(`${"✓ executor · Fix the heading parser · Fixed the parser.".padEnd(72)}   1m06s`);
    expect(row(51)).toBe("✓ executor · Fix the heading parser · Fixe…   1m06s");
    expect(row(40)).toBe("✓ executor · Fix the heading pa…   1m06s");
    expect(row(80, { result: "" })).toBe(`${"✓ executor · Fix the heading parser · done".padEnd(72)}   1m06s`);
    expect(displayWidth(row(51))).toBe(51);
  });

  test("each ending reads as a word as well as a glyph", () => {
    const row = (fields: Partial<Lane>) => text(finishedRow(done(fields), look(51), HOME));
    expect(row({ result: "" })).toBe("✓ executor · done                             1m06s");
    expect(row({ status: "aborted", result: "" })).toBe("! executor · stopped                          1m06s");
    expect(row({ status: "refusal", result: "Cannot help." })).toBe("! executor · refused · Cannot help.           1m06s");
    expect(row({ status: "error", result: "" })).toBe("✗ executor · failed                           1m06s");
    expect(row({ status: "gone", result: "" })).toBe("○ executor · ended                            1m06s");
  });

  test("a result's markdown draws: its code in the code key, dimmed in the muted row, bold kept, markers gone", () => {
    expect(finishedRow(done({ result: "Ran `just ci`, **all** green." }), look(51), HOME)).toEqual([
      { text: "✓ ", color: "success" },
      { text: "executor · Ran ", color: "inactive" },
      { text: "just ci", color: "permission", dimColor: true },
      { text: ", ", color: "inactive" },
      { text: "all", color: "inactive", bold: true },
      { text: " green.       ", color: "inactive" },
      { text: "   1m06s", color: "inactive" },
    ]);
  });

  test("a code span cut at the edge keeps its style and ends in the ellipsis", () => {
    const row = finishedRow(done({ result: `\`${"x".repeat(60)}\`` }), look(51), HOME);
    expect(row[2]).toEqual({ text: `${"x".repeat(29)}…`, color: "permission", dimColor: true });
    expect(displayWidth(text(row))).toBe(51);
  });

  test("a long result truncates and the row stays the body wide", () => {
    const row = text(finishedRow(done({ result: "r".repeat(200) }), look(51), HOME));
    expect(row).toBe(`✓ executor · ${"r".repeat(29)}…   1m06s`);
    expect(displayWidth(row)).toBe(51);
  });
});

test("statusMark gives every status its glyph and tone", () => {
  expect((["running", "idle", "waiting", "pending", "answer", "aborted", "refusal", "error", "gone"] as const).map((status) => statusMark(status, G))).toEqual([
    { glyph: "◆", color: "claude" },
    { glyph: "○", color: "inactive" },
    { glyph: "○", color: "inactive" },
    { glyph: "○", color: "inactive" },
    { glyph: "✓", color: "success" },
    { glyph: "!", color: "warning" },
    { glyph: "!", color: "warning" },
    { glyph: "✗", color: "error" },
    { glyph: "○", color: "inactive" },
  ]);
});

test("running lanes come first, oldest first; finished ones after, newest first", () => {
  const lanes = [
    lane({ id: "done-old", endedAt: START + 10, status: "answer" }),
    lane({ id: "run-new", startedAt: START + 50 }),
    lane({ id: "done-new", endedAt: START + 90, status: "answer" }),
    lane({ id: "run-old", startedAt: START + 5 }),
  ];
  expect(ordered(lanes).map((one) => one.id)).toEqual(["run-old", "run-new", "done-new", "done-old"]);
});
