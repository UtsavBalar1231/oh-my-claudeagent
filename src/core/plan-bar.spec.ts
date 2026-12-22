import { describe, expect, test } from "bun:test";
import type { NativeTask } from "./native-tasks.ts";
import { planBar, stagesOf } from "./plan-bar.ts";
import { glyphs } from "./ui-kit.ts";
import { type Piece, piecesWidth, TONE_KEYS } from "./visual.ts";

const U = glyphs("unicode");
const A = glyphs("ascii");

const task = (id: number, fields: Partial<NativeTask> = {}): NativeTask => ({
  id: String(id),
  subject: `Task ${id}`,
  description: "",
  activeForm: "",
  status: "pending",
  owner: "",
  blocks: [],
  blockedBy: [],
  run: "",
  isFinal: false,
  blockedReason: "",
  details: [],
  ...fields,
});

const ids = (stages: readonly NativeTask[][]) => stages.map((stage) => stage.map((one) => one.id));
const text = (pieces: readonly Piece[]) => pieces.map((piece) => piece.text).join("");
const done = { status: "completed" } as const;

describe("stagesOf", () => {
  test("a task stands one stage after the latest task it waits for, each stage in list order", () => {
    const tasks = [task(1), task(2, { blockedBy: ["1"] }), task(3, { blockedBy: ["1", "2"] }), task(4), task(5, { blockedBy: ["4"] })];
    expect(ids(stagesOf(tasks))).toEqual([["1", "4"], ["2", "5"], ["3"]]);
  });

  test("a blocker listed after the task it holds back still comes a stage before it", () => {
    expect(ids(stagesOf([task(1, { blockedBy: ["3"] }), task(2), task(3, { blockedBy: ["2"] })]))).toEqual([["2"], ["3"], ["1"]]);
  });

  test("a circle of blockers ends where it closes", () => {
    expect(ids(stagesOf([task(1, { blockedBy: ["2"] }), task(2, { blockedBy: ["1"] })]))).toEqual([["2"], ["1"]]);
    expect(ids(stagesOf([task(1, { blockedBy: ["1"] })]))).toEqual([["1"]]);
  });

  test("a blocker that is not on the list holds nothing back", () => {
    expect(ids(stagesOf([task(1, { blockedBy: ["99"] }), task(2)]))).toEqual([["1", "2"]]);
  });
});

describe("planBar", () => {
  test("a segment a task in its state's color, the stages set apart and the final task a flag at the end", () => {
    const tasks = [task(1, done), task(2, { blockedBy: ["1"] }), task(3, { blockedBy: ["2"] }), task(4, { isFinal: true, blockedBy: ["3"] })];
    expect(planBar(tasks, tasks, 40, U)).toEqual([
      { text: "▆".repeat(8), color: TONE_KEYS.ok },
      { text: "  " },
      { text: "▂".repeat(8), color: TONE_KEYS.info },
      { text: "  " },
      { text: "▂".repeat(8), color: TONE_KEYS.track },
      { text: "  " },
      { text: "◆", color: TONE_KEYS.plan },
    ]);
  });

  test("the tasks of one stage stand one cell apart, done first, then running, blocked and ready", () => {
    const tasks = [task(1), task(2, { blockedReason: "no git" }), task(3, { status: "in_progress" }), task(4, done)];
    expect(planBar(tasks, tasks, 15, U)).toEqual([
      { text: "▆▆▆", color: TONE_KEYS.ok },
      { text: " " },
      { text: "▆▆▆", color: TONE_KEYS.active },
      { text: " " },
      { text: "▆▆▆", color: TONE_KEYS.fail },
      { text: " " },
      { text: "▂▂▂", color: TONE_KEYS.info },
    ]);
  });

  test("a blocker in another run keeps a task low as waiting", () => {
    const tasks = [task(1, { blockedBy: ["2"], run: "a" })];
    const all = [...tasks, task(2, { run: "b" })];
    expect(planBar(tasks, all, 40, U)).toEqual([{ text: "▂".repeat(8), color: TONE_KEYS.track }]);
  });

  test("more tasks than fit share one bar in proportion, with no gaps between stages", () => {
    const tasks = Array.from({ length: 40 }, (_, index) => task(index + 1, index < 20 ? done : { blockedBy: ["99", "41"] }));
    const all = [...tasks, task(41)];
    expect(planBar(tasks, all, 10, U)).toEqual([
      { text: "▆▆▆▆▆", color: TONE_KEYS.ok },
      { text: "▂▂▂▂▂", color: TONE_KEYS.track },
    ]);
    const final = task(42, { isFinal: true });
    expect(planBar([...tasks, final], [...all, final], 10, U)).toEqual([
      { text: "▆▆▆▆", color: TONE_KEYS.ok },
      { text: "▂▂▂", color: TONE_KEYS.track },
      { text: "  " },
      { text: "◆", color: TONE_KEYS.plan },
    ]);
  });

  test("the bar is never wider than the width it is given", () => {
    const tasks = [...Array.from({ length: 12 }, (_, index) => task(index + 1, index > 5 ? { blockedBy: [String(index - 5)] } : {})), task(13, { isFinal: true })];
    for (let width = 1; width <= 80; width += 1) expect(piecesWidth(planBar(tasks, tasks, width, U))).toBeLessThanOrEqual(width);
  });

  test("the flag turns to the done color once the final task is done, and stands alone without room or other tasks", () => {
    const final = task(2, { isFinal: true, ...done });
    expect(planBar([task(1, done), final], [task(1, done), final], 20, U).at(-1)).toEqual({ text: "◆", color: TONE_KEYS.ok });
    expect(planBar([final], [final], 20, U)).toEqual([{ text: "◆", color: TONE_KEYS.ok }]);
    expect(planBar([task(1), final], [task(1), final], 3, U)).toEqual([{ text: "◆", color: TONE_KEYS.ok }]);
    expect(planBar([], [], 20, U)).toEqual([]);
  });

  test("the ASCII tier marks each state with its own character", () => {
    const tasks = [task(1, done), task(2, { status: "in_progress" }), task(3, { blockedReason: "no git" }), task(4), task(5, { blockedBy: ["4"] }), task(6, { isFinal: true })];
    expect(text(planBar(tasks, tasks, 14, A))).toBe("# > x =  .  =");
  });
});
