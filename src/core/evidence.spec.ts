import { describe, expect, test } from "bun:test";
import {
  dayLabel,
  type Evidence,
  historyByType,
  isSlotRecent,
  latestByType,
  MAX_SLOT_AGE_SECONDS,
  namesTask,
  nextTypeFilter,
  parseLedger,
  placeEntries,
  readLedger,
  rerunPrompt,
  shownIndices,
  treeMovedSince,
  provesTask } from "./evidence.ts";
import { clockOf, dayOf } from "./ui-kit.ts";

const entry = {
  type: "test",
  command: "just ci",
  exit_code: 0,
  output_snippet: "10 passed",
  timestamp: "2026-10-02T12:05:00Z",
};

describe("isSlotRecent", () => {
  test("a verification exactly at the age limit is still recent", () => {
    expect(isSlotRecent(10_000 + MAX_SLOT_AGE_SECONDS, 10_000)).toBe(true);
  });

  test("a verification one second past the age limit is not recent", () => {
    expect(isSlotRecent(10_000 + MAX_SLOT_AGE_SECONDS + 1, 10_000)).toBe(false);
  });

  test("a verification that just finished is recent", () => {
    expect(isSlotRecent(10_000, 10_000)).toBe(true);
  });
});

describe("readLedger", () => {
  test("returns the whole document and the well-formed entries, leaving a malformed one out of the entries only", () => {
    const text = JSON.stringify({ version: 1, note: "kept", entries: [entry, { type: "test" }, null] });
    const read = readLedger(text);
    expect(read).toMatchObject({ kind: "ok", document: { version: 1, note: "kept", entries: [entry, { type: "test" }, null] } });
    expect(read.kind === "ok" && read.entries.map((one) => one.command)).toEqual(["just ci"]);
  });

  test("a ledger without a version reads as version 1", () => {
    expect(readLedger(JSON.stringify({ entries: [entry] })).kind).toBe("ok");
  });

  test("a ledger without an entries list reads as no entries and keeps its document", () => {
    expect(readLedger("{}")).toEqual({ kind: "ok", document: {}, entries: [] });
  });

  test.each([
    ["text that is not JSON", "{", "unparseable"],
    ["null", "null", "shape"],
    ["an array", JSON.stringify([entry]), "shape"],
    ["entries that is not a list", '{"entries":{}}', "shape"],
    ["version 2", '{"version":2,"entries":[]}', "version"],
    ["a string version", '{"version":"1","entries":[]}', "version"],
    ["a null version", '{"version":null,"entries":[]}', "version"],
  ])("refuses %s", (_label, text, code) => {
    expect(readLedger(text)).toMatchObject({ kind: "refused", code });
  });

  test.each([
    ["an empty entries list", { entries: [] }],
    ["entries with no entry that is well formed", { entries: [{ type: "test" }, null, "test"] }],
  ])("reads %s as no entries", (_label, data) => {
    expect(readLedger(JSON.stringify(data))).toMatchObject({ kind: "ok", entries: [] });
  });

  test("an entry without output_snippet is still well formed", () => {
    const { output_snippet: _dropped, ...bare } = entry;
    const read = readLedger(JSON.stringify({ entries: [bare] }));
    expect(read.kind === "ok" && read.entries).toHaveLength(1);
  });
});

const at = (iso: string) => Date.parse(iso);

const run = (overrides: Partial<Evidence>): Evidence => ({
  type: "test",
  command: "just test",
  exitCode: 0,
  at: at("2026-10-02T12:00:00Z"),
  snippet: "",
  verifiedBy: "executor",
  taskId: "",
  run: "",
  taskList: "",
  tree: "",
  ...overrides,
});

describe("parseLedger", () => {
  test("reads every well-formed entry in file order and skips the rest", () => {
    const text = JSON.stringify({
      entries: [
        { ...entry, verified_by: "oh-my-claudeagent:executor" },
        { type: "deploy", command: "x", exit_code: 0, timestamp: "2026-10-02T12:06:00Z" },
        { type: "lint", command: "just lint", exit_code: "0", timestamp: "2026-10-02T12:07:00Z" },
        { type: "lint", command: "just lint", exit_code: 0, timestamp: "not a time" },
        null,
        { type: "final_verification", command: "just ci", exit_code: 1, timestamp: "2026-10-02T12:08:00Z", verified_by: "", plan_sha256: "ab", task_id: "7", run: "docs", task_list: "omca-repo-1a2b3c4d" },
      ],
    });
    expect(parseLedger(text)).toEqual([
      {
        type: "test",
        command: "just ci",
        exitCode: 0,
        at: at("2026-10-02T12:05:00Z"),
        snippet: "10 passed",
        verifiedBy: "oh-my-claudeagent:executor",
        taskId: "",
        run: "",
        taskList: "",
        tree: "",
      },
      { type: "final_verification", command: "just ci", exitCode: 1, at: at("2026-10-02T12:08:00Z"), snippet: "", verifiedBy: null, taskId: "7", run: "docs", taskList: "omca-repo-1a2b3c4d", tree: "" },
    ]);
  });

  test("an empty entries list reads as no entries", () => {
    expect(parseLedger('{"entries":[]}')).toEqual([]);
  });

  test("a ledger without an entries list, or that is not JSON, throws", () => {
    expect(() => parseLedger('{"items":[]}')).toThrow("it holds no entries list");
    expect(() => parseLedger("{")).toThrow("it is not valid JSON");
    expect(() => parseLedger('{"version":2}')).toThrow('its "version" is 2, and only version 1 is supported');
  });
});

test("latestByType says whether each proving type's newest run passed, in ledger type order, leaving out final verification and types never run", () => {
  const entries = [run({ type: "lint", exitCode: 1 }), run({ exitCode: 1 }), run({}), run({ type: "build", exitCode: 2 }), run({ type: "final_verification" })];
  expect(latestByType(entries)).toEqual([
    { type: "build", isPassing: false },
    { type: "test", isPassing: true },
    { type: "lint", isPassing: false },
  ]);
  expect(latestByType([])).toEqual([]);
});

describe("historyByType", () => {
  test("holds each check's runs in the order they ran, with the command and time of its newest", () => {
    const entries = [run({ exitCode: 1, command: "first", at: 1 }), run({ type: "lint", at: 2 }), run({ command: "second", at: 3 }), run({ exitCode: 2, command: "third", at: 4 })];
    expect(historyByType(entries)).toEqual([
      { type: "test", runs: [false, true, false], command: "third", at: 4 },
      { type: "lint", runs: [true], command: "just test", at: 2 },
    ]);
  });

  test("puts the checks that fail now first, then the ones run last", () => {
    const entries = [
      run({ type: "manual", exitCode: 1, at: 1 }),
      run({ type: "lint", at: 2 }),
      run({ type: "test", exitCode: 1, at: 3 }),
      run({ type: "build", at: 4 }),
    ];
    expect(historyByType(entries).map((history) => history.type)).toEqual(["test", "manual", "build", "lint"]);
  });

  test("leaves the final verification out, whether it passed or not", () => {
    expect(historyByType([run({ type: "final_verification", exitCode: 1 })])).toEqual([]);
    expect(historyByType([])).toEqual([]);
  });
});

test("nextTypeFilter steps through the types the ledger holds, then back to none", () => {
  const entries = [run({ type: "lint" }), run({}), run({ type: "final_verification" })];
  const steps: (string | null)[] = [];
  let current = nextTypeFilter(entries, null);
  while (current !== null) {
    steps.push(current);
    current = nextTypeFilter(entries, current);
  }
  expect(steps).toEqual(["test", "lint", "final_verification"]);
  expect(nextTypeFilter(entries, "build")).toBe("test");
  expect(nextTypeFilter([], null)).toBeNull();
});

describe("shownIndices", () => {
  const entries = [
    run({ type: "build", command: "bun run build" }),
    run({ command: "just test-mod", exitCode: 1, verifiedBy: "oh-my-claudeagent:explorer" }),
    run({ command: "curl -H 'Authorization: Bearer FAKE.not-a-real-token.0000' https://ci.test" }),
    run({ type: "lint", command: "just lint", exitCode: 1 }),
  ];
  const none = { type: null, isFailuresOnly: false, query: "" };

  test("no filter keeps every entry, newest first", () => {
    expect(shownIndices(entries, none, "/home/u")).toEqual([3, 2, 1, 0]);
  });

  test("a type, failures only, and both together", () => {
    expect(shownIndices(entries, { ...none, type: "test" }, "/home/u")).toEqual([2, 1]);
    expect(shownIndices(entries, { ...none, isFailuresOnly: true }, "/home/u")).toEqual([3, 1]);
    expect(shownIndices(entries, { ...none, type: "test", isFailuresOnly: true }, "/home/u")).toEqual([1]);
  });

  test("a query matches the command, the agent or the type label, ignoring case and outer spaces", () => {
    expect(shownIndices(entries, { ...none, query: " JUST " }, "/home/u")).toEqual([3, 1]);
    expect(shownIndices(entries, { ...none, query: "explorer" }, "/home/u")).toEqual([1]);
    expect(shownIndices(entries, { ...none, query: "build" }, "/home/u")).toEqual([0]);
  });

  test("a query never matches the text a mask hides", () => {
    expect(shownIndices(entries, { ...none, query: "abcdefghijklmnop" }, "/home/u")).toEqual([]);
    expect(shownIndices(entries, { ...none, query: "bearer ‹masked›" }, "/home/u")).toEqual([2]);
  });
});

test("days and clocks read in local time", () => {
  const local = new Date(2026, 9, 2, 9, 5, 7).getTime();
  expect(dayOf(local)).toBe("2026-10-02");
  expect(dayLabel(local)).toBe("Fri 2026-10-02");
  expect(clockOf(local)).toBe("09:05");
  expect(clockOf(local, true)).toBe("09:05:07");
});

describe("placeEntries", () => {
  const ones = (count: number) => Array.from({ length: count }, () => 1);
  const opens = (count: number, at: readonly number[] = [0]) => Array.from({ length: count }, (_, index) => at.includes(index));

  test("a list that fits starts at its first entry", () => {
    expect(placeEntries([2, 1, 1], opens(3), 0, 1, 10)).toEqual({ start: 0, end: 3 });
  });

  test("the window keeps its start while the focus is inside it", () => {
    expect(placeEntries(ones(20), opens(20), 4, 6, 5)).toEqual({ start: 4, end: 8 });
  });

  test("a focus below the window moves it the least, counting the heading of a window opened mid-day", () => {
    expect(placeEntries(ones(20), opens(20), 0, 9, 5)).toEqual({ start: 6, end: 10 });
  });

  test("a focus above the window starts the window on it", () => {
    expect(placeEntries(ones(20), opens(20), 10, 3, 5)).toEqual({ start: 3, end: 7 });
  });

  test("a window opened on a day's first entry spends no extra row on the heading", () => {
    expect(placeEntries([1, 1, 1, 2, 1, 1, 1], opens(7, [0, 3]), 0, 4, 4)).toEqual({ start: 3, end: 6 });
  });

  test("an opened entry taller than the room still shows, alone", () => {
    expect(placeEntries([1, 9, 1], opens(3), 0, 1, 4)).toEqual({ start: 1, end: 2 });
  });

  test("the window never leaves rows empty below the last entry", () => {
    expect(placeEntries(ones(10), opens(10), 9, 9, 5)).toEqual({ start: 6, end: 10 });
  });

  test("no entries is an empty window", () => {
    expect(placeEntries([], [], 3, 0, 5)).toEqual({ start: 0, end: 0 });
  });
});

describe("rerunPrompt", () => {
  test("a check is run again and logged as its own type", () => {
    expect(rerunPrompt("lint", "just lint")).toBe("Run `just lint` again and log the result with evidence_log as lint evidence.");
  });

  test("a final verification is logged as a verdict", () => {
    expect(rerunPrompt("final_verification", "just ci")).toBe(
      "Run the final verification again (`just ci`) and log the verdict with evidence_log as final_verification evidence.",
    );
  });
});

describe("treeMovedSince", () => {
  const stamped = (tree: string) => run({ tree });

  test("a later entry on another tree means the code moved", () => {
    const verdict = stamped("a");
    expect(treeMovedSince([verdict, stamped("b")], verdict)).toBe(true);
  });

  test("a later entry on the same tree means it did not", () => {
    const verdict = stamped("a");
    expect(treeMovedSince([stamped("z"), verdict, stamped("a")], verdict)).toBe(false);
  });

  test("a later entry of another checkout says nothing", () => {
    const verdict = run({ tree: "a", worktree: "/wt" });
    expect(treeMovedSince([verdict, stamped("b")], verdict)).toBe(false);
    expect(treeMovedSince([verdict, run({ tree: "b", worktree: "/wt" })], verdict)).toBe(true);
  });

  test("an unstamped later entry says nothing", () => {
    const verdict = stamped("a");
    expect(treeMovedSince([verdict, stamped("")], verdict)).toBe(false);
  });

  test("an unstamped entry never reads as moved", () => {
    const verdict = stamped("");
    expect(treeMovedSince([verdict, stamped("b")], verdict)).toBe(false);
  });

  test("after an entry git was too slow to stamp, two different trees mean the code moved", () => {
    const verdict = run({ tree: "", treeUnfinished: true });
    expect(treeMovedSince([verdict, stamped("b"), stamped("b")], verdict)).toBe(false);
    expect(treeMovedSince([verdict, stamped("b"), stamped("c")], verdict)).toBe(true);
  });
});

describe("a verdict names one task of one run on one list", () => {
  const task = { list: "omca-repo-1a2b3c4d", run: "docs", id: "7" };
  const verdict = (overrides: Partial<Evidence>) => run({ type: "final_verification", taskId: "7", run: "docs", taskList: "omca-repo-1a2b3c4d", ...overrides });

  test("provesTask holds only for a passing verdict with the task's id, run and list", () => {
    expect(provesTask(verdict({}), task)).toBe(true);
    expect(provesTask(verdict({ exitCode: 1 }), task)).toBe(false);
    expect(provesTask(verdict({ type: "test" }), task)).toBe(false);
  });

  test("the same id on another list, or in another run, proves nothing", () => {
    expect(provesTask(verdict({ taskList: ".omca/state/tasks" }), task)).toBe(false);
    expect(provesTask(verdict({ run: "release" }), task)).toBe(false);
    expect(provesTask(verdict({ taskId: "8" }), task)).toBe(false);
  });

  test("a verdict logged without its run and list proves nothing, even for a task whose list or run reads empty", () => {
    expect(provesTask(verdict({ run: "", taskList: "" }), task)).toBe(false);
    expect(provesTask(verdict({ taskList: "" }), { ...task, list: "" })).toBe(false);
    expect(provesTask(verdict({ taskId: "" }), task)).toBe(false);
  });

  test("namesTask ignores the outcome, so a failing verdict still names its task", () => {
    expect(namesTask(verdict({ exitCode: 1 }), task)).toBe(true);
    expect(namesTask(verdict({ exitCode: 1, taskList: "other" }), task)).toBe(false);
  });
});
