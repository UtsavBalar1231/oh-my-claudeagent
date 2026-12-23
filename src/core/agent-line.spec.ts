import { describe, expect, test } from "bun:test";
import { agentLine, type AgentLine } from "./agent-line.ts";
import type { Lane } from "./mission.ts";
import { displayWidth, glyphs, shortType } from "./ui-kit.ts";
import type { Piece } from "./visual.ts";

const G = glyphs("unicode");
const A = glyphs("ascii");

const lane = (fields: Partial<Lane> = {}): Lane => ({
  id: "a-1",
  type: "oh-my-claudeagent:executor",
  description: "Fix the heading parser",
  model: "claude-sonnet-5-5",
  effort: "high",
  startedAt: 0,
  endedAt: null,
  inputTokens: 3200,
  outputTokens: 1300,
  costUsd: 0.04,
  status: "running",
  prompt: "",
  calls: 1,
  tool: null,
  output: "",
  result: "",
  ...fields,
});

const RUNNING = { tool: "Bash", summary: "just test", ok: null, at: 20_000, durationMs: null };

const of = (fields: Partial<AgentLine> = {}): AgentLine => ({ lane: lane(), calls: [RUNNING], span: { from: 0, to: 40_000 }, nameCells: 9, columns: 120, g: G, home: "/home/u", ...fields });
const text = (pieces: readonly Piece[]): string => pieces.map((piece) => piece.text).join("");
const row = (fields: Partial<AgentLine> = {}): string => text(agentLine(of(fields)));

describe("agentLine", () => {
  test("a wide row: name, task, trace, what it does now, then cost and time at the right edge", () => {
    const pieces = agentLine(of());
    expect(text(pieces)).toBe(`executor   ${"Fix the heading parser".padEnd(36)}  ${"▁".repeat(10)}${"▆".repeat(11)}  ${"running just test".padEnd(35)}  ~$0.04  40s`);
    expect(pieces[0]).toEqual({ text: "executor ", color: "green_FOR_SUBAGENTS_ONLY", bold: true });
  });

  test("the doing column gives way under 96 columns and the trace under 64", () => {
    expect(row({ columns: 96 })).toContain("running just test");
    expect(row({ columns: 95 })).not.toContain("running");
    expect(row({ columns: 95 })).toContain("▆");
    expect(row({ columns: 64 })).toContain("▆");
    expect(row({ columns: 63 })).not.toMatch(/[▁▆]/);
    expect(row({ columns: 63 })).toBe(`executor   ${"Fix the heading parser".padEnd(39)}  ~$0.04  40s`);
  });

  test("with no task a narrow row says what the agent does in its place", () => {
    expect(row({ lane: lane({ description: "" }), columns: 40 })).toBe("executor   running just te…  ~$0.04  40s");
  });

  test("an ended agent says how it ended, over the time it ran", () => {
    const ended = lane({ endedAt: 12_000, status: "answer", result: "Fixed." });
    expect(row({ lane: ended, calls: [] })).toContain("✓ Fixed.");
    expect(row({ lane: ended, calls: [] })).toEndWith("  12s");
  });

  test("a cost under half a cent reads as less than a cent, unmarked, and no cost draws nothing", () => {
    expect(row({ lane: lane({ costUsd: 0.002 }) })).toEndWith("  <$0.01  40s");
    for (const costUsd of [null, 0]) expect(row({ lane: lane({ costUsd }) })).not.toContain("$");
  });

  test("a narrow row drops the cost, then cuts the name, and keeps the time", () => {
    expect(row({ columns: 24 })).toBe("executor     ~$0.04  40s");
    expect(row({ columns: 23 })).toBe("executor   Fix th…  40s");
    expect(row({ columns: 20, nameCells: 14, lane: lane({ startedAt: -3_900_000 }) })).toBe("executor       1h05m");
    expect(row({ columns: 20, nameCells: 14, lane: lane({ type: "general-purpose-agent", startedAt: -3_900_000 }) })).toBe("general-pu…    1h05m");
  });

  test("a name longer than its cells is cut to them", () => {
    expect(row({ lane: lane({ type: "pr-review-toolkit:silent-failure-hunter" }), nameCells: 14, columns: 80 })).toStartWith("silent-failur…  Fix the heading parser");
  });

  test("a secret in the call under way or the result is masked", () => {
    const secret = { ...RUNNING, summary: "curl -H 'Authorization: Bearer FAKE.not-a-real-token.0000' /home/u/x" };
    expect(row({ calls: [secret], columns: 200 })).toContain("Bearer ‹masked›' ~/x");
    expect(row({ lane: lane({ endedAt: 1_000, status: "answer", result: "token=s3cr3t-value" }) })).toContain("token=‹masked›");
  });

  const TYPES = ["a", "oh-my-claudeagent:executor", "general-purpose", "pr-review-toolkit:silent-failure-hunter"];
  const VARIANTS: readonly Partial<Lane>[] = [
    {},
    { costUsd: null },
    { costUsd: 99.5, startedAt: -86_400_000 },
    { costUsd: 0.001, description: "" },
    { description: "漢字の説明と長いタスク ".repeat(8) },
    { endedAt: 3_000, status: "error", result: "It **broke** ".repeat(30) },
  ];

  test("every row from 20 to 200 columns is exactly its columns, in both glyph tiers", () => {
    for (const g of [G, A]) {
      for (const type of TYPES) {
        for (const fields of VARIANTS) {
          for (let columns = 20; columns <= 200; columns++) {
            const nameCells = Math.min(14, shortType(type).length);
            const drawn = row({ lane: lane({ type, ...fields }), nameCells, columns, g });
            expect(displayWidth(drawn), `${type} ${JSON.stringify(fields).slice(0, 40)} at ${columns}`).toBe(columns);
          }
        }
      }
    }
  });

  test("rows of different names, costs and times line up their task and trace columns", () => {
    const rows: Partial<Lane>[] = [
      { type: "oh-my-claudeagent:architect", description: "Task" },
      { costUsd: null, description: "Task" },
      { costUsd: 12.5, startedAt: -3_900_000, description: "Task" },
      { endedAt: 3_000, status: "answer", description: "Task" },
    ];
    // Every agent began before the span, so each trace fills its column from the first cell.
    const starts = (columns: number) =>
      new Set(rows.map((fields) => {
        const drawn = row({ lane: lane({ ...fields, startedAt: fields.startedAt ?? 0 }), calls: [], columns });
        return `${drawn.indexOf("Task")} ${drawn.indexOf("▁")}`;
      }));
    for (let columns = 64; columns <= 200; columns++) expect([...starts(columns)], `at ${columns}`).toHaveLength(1);
  });
});
