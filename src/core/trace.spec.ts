import { describe, expect, test } from "bun:test";
import { actOf, axis, legend, type Life, trace, type TraceCall, traceWords } from "./trace.ts";
import { displayWidth, glyphs } from "./ui-kit.ts";
import type { Piece } from "./visual.ts";

const G = glyphs("unicode");
const A = glyphs("ascii");

const text = (pieces: readonly Piece[]): string => pieces.map((piece) => piece.text).join("");

const call = (tool: string, at: number, durationMs: number | null, ok: boolean | null = true): TraceCall => ({ tool, ok, at, durationMs });

// One cell a second over ten seconds, for an agent that began with the span and still runs.
const LIVE: Life = { startedAt: 0, endedAt: null };
const TEN = { from: 0, to: 10_000 };
const drawn = (calls: readonly TraceCall[], life = LIVE, span = TEN, width = 10, isAscii = false): string => text(trace(calls, life, span, width, isAscii));

describe("actOf", () => {
  test("a failure outranks the tool, then edits, then a shell command running or run; everything else reads", () => {
    expect(actOf({ tool: "Edit", ok: false })).toBe("failed");
    expect(["Edit", "Write", "NotebookEdit"].map((tool) => actOf({ tool, ok: true }))).toEqual(["edit", "edit", "edit"]);
    expect(["Bash", "PowerShell", "Monitor"].map((tool) => actOf({ tool, ok: true }))).toEqual(["ran", "ran", "ran"]);
    expect(actOf({ tool: "Bash", ok: null })).toBe("running");
    expect([actOf({ tool: "Read", ok: true }), actOf({ tool: "Grep", ok: null })]).toEqual(["look", "look"]);
  });
});

describe("trace", () => {
  test("each act draws its own height and color, thinking between them", () => {
    expect(trace([call("Read", 1_000, 500), call("Edit", 3_000, 500), call("Bash", 5_000, 500), call("Bash", 7_000, 500, false)], LIVE, TEN, 10, false)).toEqual([
      { text: "▁", color: "subtle" },
      { text: "▂", color: "ide" },
      { text: "▁", color: "subtle" },
      { text: "▄", color: "autoAccept" },
      { text: "▁", color: "subtle" },
      { text: "▆", color: "success" },
      { text: "▁", color: "subtle" },
      { text: "█", color: "error" },
      { text: "▁▁", color: "subtle" },
    ]);
  });

  test("the strongest act that touches a cell takes it, whichever came first", () => {
    const calls = [call("Edit", 2_000, 100), call("Read", 2_200, 100), call("Bash", 4_000, 100), call("Edit", 4_200, 100)];
    expect(drawn(calls)).toBe("▁▁▄▁▆▁▁▁▁▁");
  });

  test("a short failure between two long calls is kept", () => {
    const calls = [call("Read", 0, 4_400), call("Bash", 4_500, 10, false), call("Read", 4_600, 5_000)];
    expect(drawn(calls)).toBe("▂▂▂▂█▂▂▂▂▂");
  });

  test("cells before the agent started and after it ended are blank, and a call is cut at its end", () => {
    expect(drawn([call("Read", 3_000, 500)], { startedAt: 2_000, endedAt: 6_500 })).toBe("  ▁▂▁▁▁   ");
    expect(drawn([call("Bash", 3_000, 60_000)], { startedAt: 2_000, endedAt: 5_500 })).toBe("  ▁▆▆▆    ");
  });

  test("a call under way runs to now, and a call recorded without its start is not drawn", () => {
    expect(drawn([call("Bash", 6_000, null, null)])).toBe("▁▁▁▁▁▁▆▆▆▆");
    expect(drawn([{ tool: "Bash", ok: false, durationMs: 100 }])).toBe("▁▁▁▁▁▁▁▁▁▁");
  });

  test("a call of no length marks its one cell, and one at the span's end the last cell", () => {
    expect(drawn([call("Read", 5_000, 0)])).toBe("▁▁▁▁▁▂▁▁▁▁");
    expect(drawn([call("Read", 10_000, 0)])).toBe("▁▁▁▁▁▁▁▁▁▂");
    expect(drawn([], { startedAt: 0, endedAt: 0 }, { from: 0, to: 0 }, 4)).toBe("▁   ");
  });

  test("a call that began before the span starts in the first cell", () => {
    expect(drawn([call("Read", -5_000, 6_000)], { startedAt: -5_000, endedAt: null })).toBe("▂▂▁▁▁▁▁▁▁▁");
  });

  test("ASCII draws every act in ASCII", () => {
    const calls = [call("Read", 1_000, 100), call("Edit", 3_000, 100), call("Bash", 5_000, 100), call("Bash", 7_000, 100, false), call("Bash", 9_000, null, null)];
    expect(drawn(calls, LIVE, TEN, 10, true)).toBe("_._=_#_x_>");
  });

  test("a trace is exactly its width, and nothing below one cell", () => {
    for (let width = 1; width <= 200; width++) expect(displayWidth(drawn([call("Bash", 10, null, null)], LIVE, TEN, width)), `at ${width}`).toBe(width);
    expect([0, -3].map((width) => trace([], LIVE, TEN, width, false))).toEqual([[], []]);
  });
});

test("traceWords counts calls by kind, one singular, a running command among neither", () => {
  expect(traceWords([])).toBe("no calls yet");
  expect(traceWords([call("Read", 0, 1), call("Edit", 0, 1), call("Bash", 0, 1), call("Bash", 0, 1, false)])).toBe("1 read, 1 edit, 1 command, 1 failure");
  const two = [call("Grep", 0, 1), call("Read", 0, 1), call("Edit", 0, 1), call("Write", 0, 1), call("Bash", 0, 1), call("Bash", 0, 1), call("Read", 0, 1, false), call("Edit", 0, 1, false)];
  expect(traceWords(two)).toBe("2 reads, 2 edits, 2 commands, 2 failures");
  expect(traceWords([call("Bash", 0, null, null)])).toBe("no calls yet");
});

describe("axis", () => {
  const line = (cells: number) => ` ${"─".repeat(cells - 2)} `;
  const drawnAxis = (to: number, width: number, isLive: boolean) => text(axis({ from: 0, to }, width, G, isLive));

  test("labels stand where each step begins, the rule between them, and now at the right edge while it runs", () => {
    expect(axis({ from: 0, to: 60_000 }, 43, G, true)).toEqual([
      { text: "0s", color: "inactive" },
      { text: line(20), color: "subtle" },
      { text: "30s", color: "inactive" },
      { text: line(15), color: "subtle" },
      { text: "now", color: "claude" },
    ]);
    expect(drawnAxis(60_000, 43, false)).toBe(`0s${line(20)}30s${line(18)}`);
  });

  test("a whole minute or hour is labelled without its empty seconds or minutes", () => {
    expect(drawnAxis(600_000, 80, true)).toBe(`0s${line(14)}2m${line(14)}4m${line(14)}6m${line(14)}8m${line(11)}now`);
    expect(drawnAxis(7_200_000, 100, false)).toContain(" 30m ");
    expect(drawnAxis(7_200_000, 100, false)).toContain(" 1h ");
    expect(drawnAxis(7_200_000, 100, false)).toContain(" 1h30m ");
    expect(drawnAxis(180_000, 100, false)).toContain(" 30s ");
  });

  test("it is exactly as wide as asked, or only now where that alone overfills, and its labels come in order", () => {
    const seconds = (label: string) => [...label.matchAll(/(\d+)([hms])/g)].reduce((sum, [, n, unit]) => sum + Number(n) * (unit === "h" ? 3600 : unit === "m" ? 60 : 1), 0);
    for (const to of [1, 999, 5_000, 59_000, 90_000, 125_000, 3_600_000, 9_000_000, 200_000_000]) {
      for (let width = 3; width <= 200; width++) {
        for (const isLive of [true, false]) {
          const drawn = drawnAxis(to, width, isLive);
          expect(displayWidth(drawn), `${to} at ${width}`).toBe(width);
          const at = drawn.split(/[ ─]+/).filter((label) => label !== "" && label !== "now").map(seconds);
          expect(at, `${to} at ${width}`).toEqual([...new Set(at)].sort((a, b) => a - b));
        }
      }
    }
    expect(drawnAxis(60_000, 2, true)).toBe("now");
  });

  test("ASCII rules the axis in ASCII", () => {
    expect(text(axis({ from: 0, to: 60_000 }, 43, A, true))).toBe(`0s ${"-".repeat(18)} 30s ${"-".repeat(13)} now`);
  });
});

describe("legend", () => {
  const FULL = "▂ reads   ▄ edits   ▆ ran   █ failed   ▆ running   ▁ thinks";

  test("each bar is named in its color", () => {
    expect(legend(7, false)).toEqual([
      { text: "▂", color: "ide" },
      { text: " reads", color: "inactive" },
    ]);
    expect(text(legend(200, false))).toBe(FULL);
    expect(text(legend(200, true))).toBe(". reads   = edits   # ran   x failed   > running   _ thinks");
  });

  test("an entry that does not fit is left out whole, with every one after it", () => {
    const entries = FULL.split("   ");
    for (let width = 0; width <= 70; width++) {
      const drawn = text(legend(width, false));
      const count = drawn === "" ? 0 : drawn.split("   ").length;
      expect(drawn, `at ${width}`).toBe(entries.slice(0, count).join("   "));
      expect(displayWidth(drawn)).toBeLessThanOrEqual(width);
      const next = entries.slice(0, count + 1).join("   ");
      if (count < entries.length) expect(displayWidth(next), `at ${width}`).toBeGreaterThan(width);
    }
  });
});
