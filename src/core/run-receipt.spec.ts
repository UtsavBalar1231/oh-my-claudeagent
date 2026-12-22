import { describe, expect, test } from "bun:test";
import type { NativeTask } from "./native-tasks.ts";
import { type RunReceipt, receiptBar, receiptFacts, receiptFrom, runReceipt } from "./run-receipt.ts";
import { glyphs } from "./ui-kit.ts";
import { type Piece, piecesWidth, TONE_KEYS } from "./visual.ts";

const U = glyphs("unicode");
const A = glyphs("ascii");
const RUN = "dotman-rewrite";

const task = (id: number, fields: Partial<NativeTask> = {}): NativeTask => ({
  id: String(id),
  subject: `Task ${id}`,
  description: "",
  activeForm: "",
  status: "completed",
  owner: "",
  blocks: [],
  blockedBy: [],
  run: RUN,
  isFinal: false,
  blockedReason: "",
  details: [],
  ...fields,
});

const text = (pieces: readonly Piece[]) => pieces.map((piece) => piece.text).join("");

// Stages 1: #1 and #2 (given up on); stage 2: #3; then the final task. #5 is another run's.
const TASKS = [task(1), task(2, { blockedReason: "no git" }), task(3, { blockedBy: ["1"] }), task(4, { blockedBy: ["3"], isFinal: true }), task(5, { run: "other", blockedReason: "x" })];
const check = (at: number, exitCode: number, type = "test") => ({ at, exitCode, type });
const END = {
  at: 90_000,
  costUsd: 1.75,
  checks: [check(999, 1), check(1000, 0), check(2000, 1), check(3000, 0, "lint"), check(4000, 0, "final_verification")],
  agents: [{ startedAt: 999 }, { startedAt: 1000 }, { startedAt: 5000 }],
};

describe("runReceipt", () => {
  test("counts the run's finished tasks by stage and what happened from its start on, the final verdict aside", () => {
    expect(runReceipt(TASKS, RUN, { at: 1000, costUsd: 1 }, END)).toEqual({
      stages: [1, 1],
      blocked: 1,
      checks: { passed: 2, failed: 1 },
      agents: 2,
      durationMs: 89_000,
      costUsd: 0.75,
    });
  });

  test("without a known start only the plan is counted", () => {
    expect(runReceipt(TASKS, RUN, undefined, END)).toEqual({ stages: [1, 1], blocked: 1, checks: null, agents: null, durationMs: null, costUsd: null });
  });

  test("a cost unread at either end is none, and neither cost nor duration goes below zero", () => {
    expect(runReceipt(TASKS, RUN, { at: 1000, costUsd: null }, END).costUsd).toBeNull();
    expect(runReceipt(TASKS, RUN, { at: 1000, costUsd: 1 }, { ...END, costUsd: null }).costUsd).toBeNull();
    const back = runReceipt(TASKS, RUN, { at: 100_000, costUsd: 2 }, END);
    expect([back.costUsd, back.durationMs]).toEqual([0, 0]);
  });
});

const RECEIPT: RunReceipt = { stages: [2, 3], blocked: 1, checks: { passed: 4, failed: 2 }, agents: 3, durationMs: 754_000, costUsd: 1.5 };

describe("receiptFrom", () => {
  test("reads back a receipt, with or without the facts that need the start", () => {
    expect(receiptFrom(JSON.parse(JSON.stringify(RECEIPT)))).toEqual(RECEIPT);
    const unknown = { stages: [], blocked: 0, checks: null, agents: null, durationMs: null, costUsd: null };
    expect(receiptFrom(unknown)).toEqual(unknown);
    expect(receiptFrom({ ...RECEIPT, checks: { passed: 4, failed: 2, extra: "x" }, extra: 1 })).toEqual(RECEIPT);
  });

  test("refuses data that is not a record", () => {
    for (const data of [undefined, null, "receipt", 3, []]) expect(receiptFrom(data)).toBeUndefined();
  });

  const WRONG: Record<string, readonly unknown[]> = {
    stages: [undefined, null, 5, "1", [1, -1], [1, "2"], [Number.NaN]],
    blocked: [undefined, null, "1", -1, Number.POSITIVE_INFINITY],
    checks: [undefined, "4", 4, {}, { passed: 4 }, { failed: 2 }, { passed: 4, failed: -1 }, { passed: "4", failed: 2 }],
    agents: [undefined, "3", -1],
    durationMs: [undefined, "754000", -1, Number.NaN],
    costUsd: [undefined, "1.5", -1, Number.POSITIVE_INFINITY],
  };
  for (const [part, values] of Object.entries(WRONG)) {
    test(`refuses a receipt whose ${part} has the wrong shape`, () => {
      for (const value of values) expect(receiptFrom({ ...RECEIPT, [part]: value })).toBeUndefined();
    });
  }
});

describe("receiptFacts", () => {
  test("says what the run took, the final task counted with the others", () => {
    expect(text(receiptFacts(RECEIPT, U))).toBe("6 tasks · 1 blocked · 4 checks passed, 2 failed on the way · 3 agents · 12m34s · ~$1.50");
  });

  test("a count is bold before its word, and failures are in the failing color", () => {
    const facts = receiptFacts(RECEIPT, U);
    expect(facts.slice(0, 2)).toEqual([{ text: "6", bold: true }, { text: " tasks", color: TONE_KEYS.muted }]);
    expect(facts.filter((piece) => piece.color === TONE_KEYS.fail)).toEqual([
      { text: "1", color: TONE_KEYS.fail, bold: true },
      { text: "2", color: TONE_KEYS.fail, bold: true },
    ]);
  });

  test("one of each reads in the singular, and what is unknown or nothing is left out", () => {
    const one = { stages: [], blocked: 0, checks: { passed: 1, failed: 0 }, agents: 1, durationMs: 5000, costUsd: 0 };
    expect(text(receiptFacts(one, U))).toBe("1 task · 1 check passed · 1 agent · 5s");
    expect(text(receiptFacts({ ...one, checks: { passed: 0, failed: 0 }, agents: 0, durationMs: null, costUsd: null }, U))).toBe("1 task");
    expect(text(receiptFacts({ ...one, checks: null, agents: null, durationMs: null }, U))).toBe("1 task");
    expect(text(receiptFacts({ ...one, checks: { passed: 0, failed: 2 }, agents: null }, A))).toBe("1 task - 0 checks passed, 2 failed on the way - 5s");
  });
});

describe("receiptBar", () => {
  test("a segment a task in the done color, the stages set apart, an empty stage left out and the flag at the end", () => {
    expect(receiptBar([2, 0, 1], 40, U)).toEqual([
      { text: "▆▆▆▆▆▆", color: TONE_KEYS.ok },
      { text: " " },
      { text: "▆▆▆▆▆▆", color: TONE_KEYS.ok },
      { text: "  " },
      { text: "▆▆▆▆▆▆", color: TONE_KEYS.ok },
      { text: "  " },
      { text: "◆", color: TONE_KEYS.ok },
    ]);
  });

  test("its segments shorten as the width narrows, then join into one bar cut to the width", () => {
    expect(text(receiptBar([2, 1], 12, U))).toBe("▆▆ ▆▆  ▆▆  ◆");
    expect(text(receiptBar([2, 1], 9, U))).toBe("▆ ▆  ▆  ◆");
    expect(text(receiptBar([2, 1], 8, U))).toBe("▆▆▆  ◆");
    expect(text(receiptBar([20, 20], 10, U))).toBe("▆▆▆▆▆▆▆  ◆");
  });

  test("the bar is never wider than the width it is given", () => {
    for (let width = 3; width <= 80; width += 1) expect(piecesWidth(receiptBar([4, 7, 1, 9], width, U))).toBeLessThanOrEqual(width);
  });

  test("a run whose only finished task is the final one draws the flag alone", () => {
    expect(receiptBar([], 40, U)).toEqual([{ text: "◆", color: TONE_KEYS.ok }]);
    expect(receiptBar([0], 40, U)).toEqual([{ text: "◆", color: TONE_KEYS.ok }]);
  });

  test("the ASCII tier draws it in ASCII", () => {
    expect(text(receiptBar([1, 1], 11, A))).toBe("###  ###  =");
  });
});
