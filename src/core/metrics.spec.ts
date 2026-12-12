import { describe, expect, test } from "bun:test";
import {
  aggregate,
  heldShare,
  type MetricsRecord,
  median,
  outcomeOf,
  parseRecord,
  parseRecords,
  recordPath,
  reopenedRecord,
  sessionDir,
  taskIdFor,
} from "./metrics.ts";

function record(fields: Partial<MetricsRecord> = {}): MetricsRecord {
  return {
    session_id: "s1",
    agent_id: "a-1",
    agent_type: "oh-my-claudeagent:executor",
    model: "claude-sonnet-5-5",
    effort: "high",
    started_at: "2026-10-02T12:00:00.000Z",
    ended_at: "2026-10-02T12:05:00.000Z",
    duration_ms: 300_000,
    input_tokens: 1000,
    output_tokens: 100,
    estimated_cost_usd: 0.003,
    outcome: "completed",
    evidence_logged: true,
    ...fields,
  };
}

describe("outcomeOf", () => {
  test.each([
    [{ isAborted: false, answer: "Fixed the parser." }, "completed"],
    [{ isAborted: true, answer: "Fixed half of it" }, "aborted"],
    [{ isAborted: true, answer: "" }, "aborted"],
    [{ isAborted: false, answer: "" }, "empty"],
    [{ isAborted: false, answer: " \n\t" }, "empty"],
  ] as const)("%j is %s", (turn, outcome) => {
    expect(outcomeOf(turn)).toBe(outcome);
  });
});

describe("recordPath", () => {
  test("names one file per delegation under the session's directory", () => {
    expect(recordPath("/work", "00000000-0000-4000-8000-000000000001", "a1b2c3")).toBe(
      "/work/.omca/metrics/00000000-0000-4000-8000-000000000001/a1b2c3.json",
    );
  });

  test.each([
    ["../s1", "a-1"],
    ["s1", "../../etc/passwd"],
    ["s1", "a/1"],
    ["", "a-1"],
    ["s1", ""],
    ["s1", "-a"],
    ["s1", "a".repeat(129)],
    ["s1", "nul"],
    ["s1", "COM1"],
    ["CON", "a-1"],
  ])("refuses session %p agent %p", (sessionId, agentId) => {
    expect(recordPath("/work", sessionId, agentId)).toBeUndefined();
  });
});

describe("sessionDir", () => {
  test("names the directory that holds the session's records, and refuses an id that could leave it", () => {
    expect(sessionDir("/work", "s1")).toBe("/work/.omca/metrics/s1");
    expect(sessionDir("/work", "../s1")).toBeUndefined();
  });
});

describe("parseRecord", () => {
  test("reads a running and a finished record back exactly", () => {
    const running = record({ ended_at: null, duration_ms: null, input_tokens: 0, output_tokens: 0, estimated_cost_usd: null, outcome: "running", evidence_logged: null });
    expect(parseRecord(JSON.stringify(running))).toEqual(running);
    expect(parseRecord(JSON.stringify(record()))).toEqual(record());
  });

  const outcome = { checks_run: 2, checks_failed: 1, last_check_exit: 0, task_id: "3", reopened: false };

  test("reads the outcome fields back, and a record without them still parses with each absent", () => {
    expect(parseRecord(JSON.stringify(record(outcome)))).toEqual(record(outcome));
    expect(parseRecord(JSON.stringify(record({ ...outcome, last_check_exit: null, task_id: null })))).toMatchObject({ last_check_exit: null, task_id: null });
    const old = parseRecord(JSON.stringify(record()));
    for (const name of ["checks_run", "checks_failed", "last_check_exit", "task_id", "reopened"]) expect(old).not.toHaveProperty(name);
  });

  test.each([
    ["checks_run", -1],
    ["checks_run", "2"],
    ["checks_failed", 1.5],
    ["last_check_exit", "0"],
    ["last_check_exit", -1],
    ["task_id", 3],
    ["reopened", "yes"],
  ])("skips a record whose %s is %p", (name, value) => {
    expect(parseRecord(JSON.stringify({ ...record(outcome), [name]: value }))).toBeUndefined();
  });

  test.each([
    ["not JSON", "{"],
    ["an array", "[]"],
    ["null", "null"],
    ["an unknown outcome", JSON.stringify(record({ outcome: "done" as MetricsRecord["outcome"] }))],
    ["a missing agent type", JSON.stringify({ ...record(), agent_type: undefined })],
    ["negative tokens", JSON.stringify(record({ input_tokens: -1 }))],
    ["a fractional duration", JSON.stringify(record({ duration_ms: 1.5 }))],
    ["a bad start time", JSON.stringify(record({ started_at: "noon" }))],
    ["a cost given as text", JSON.stringify({ ...record(), estimated_cost_usd: "0.01" })],
  ])("skips %s", (_, text) => {
    expect(parseRecord(text)).toBeUndefined();
  });
});

test("parseRecords keeps the readable records and counts each unparseable or unread one as skipped", () => {
  expect(parseRecords([JSON.stringify(record()), "{", undefined, JSON.stringify(record({ agent_id: "a-2" }))])).toEqual({
    records: [record(), record({ agent_id: "a-2" })],
    skipped: 2,
  });
  expect(parseRecords([])).toEqual({ records: [], skipped: 0 });
});

describe("median", () => {
  test.each([
    [[], 0],
    [[7], 7],
    [[30, 10, 20], 20],
    [[40, 10, 30, 20], 25],
    [[1000, 2001], 1500.5],
  ])("of %j is %p", (values, expected) => {
    expect(median(values)).toBe(expected);
  });
});

describe("aggregate", () => {
  test("groups by agent type with exact totals, the median of finished runs and outcome counts", () => {
    const rows = aggregate([
      record({ agent_id: "e1", duration_ms: 60_000, input_tokens: 1200, output_tokens: 300, estimated_cost_usd: 0.0054, evidence_logged: true }),
      record({ agent_id: "e2", duration_ms: 120_000, input_tokens: 800, output_tokens: 200, estimated_cost_usd: 0.0036, outcome: "aborted", evidence_logged: false }),
      record({ agent_id: "e3", duration_ms: 30_000, input_tokens: 0, output_tokens: 0, estimated_cost_usd: 0, outcome: "empty", evidence_logged: null }),
      record({ agent_id: "e4", ended_at: null, duration_ms: null, input_tokens: 0, output_tokens: 0, estimated_cost_usd: null, outcome: "running", evidence_logged: null }),
      record({ agent_id: "o1", agent_type: "oh-my-claudeagent:architect", model: "claude-fable-5-1", duration_ms: 400_000, estimated_cost_usd: 0.1, evidence_logged: false }),
    ]);
    expect(rows).toEqual([
      {
        agentType: "oh-my-claudeagent:executor",
        count: 4,
        medianDurationMs: 60_000,
        inputTokens: 2000,
        outputTokens: 500,
        estimatedCostUsd: 0.009,
        unpriced: 0,
        outcomes: { running: 1, completed: 1, aborted: 1, empty: 1 },
        evidenceRate: 1 / 3,
        checked: 0,
        held: 0,
      },
      {
        agentType: "oh-my-claudeagent:architect",
        count: 1,
        medianDurationMs: 400_000,
        inputTokens: 1000,
        outputTokens: 100,
        estimatedCostUsd: 0.1,
        unpriced: 0,
        outcomes: { running: 0, completed: 1, aborted: 0, empty: 0 },
        evidenceRate: 0,
        checked: 0,
        held: 0,
      },
    ]);
  });

  // Four times the input takes about four to five times as long when the grouping is linear and
  // sorts once, and sixteen times as long when it is quadratic; 12 leaves room for a loaded runner.
  test("groups a long run of one agent type in linear time", () => {
    const fastest = (count: number): number => {
      const records = Array.from({ length: count }, (_, i) => record({ agent_id: `a${i}` }));
      aggregate(records);
      const times = Array.from({ length: 7 }, () => {
        const start = performance.now();
        aggregate(records);
        return performance.now() - start;
      });
      return Math.min(...times);
    };
    const small = fastest(15_000);
    const large = fastest(60_000);
    expect(large / Math.max(small, 0.5)).toBeLessThan(12);
    expect(aggregate(Array.from({ length: 60_000 }, (_, i) => record({ agent_id: `a${i}` })))[0]?.count).toBe(60_000);
  });

  test("sums costs without float drift: ten runs at $0.1 total exactly $1", () => {
    const rows = aggregate(Array.from({ length: 10 }, (_, i) => record({ agent_id: `a${i}`, estimated_cost_usd: 0.1 })));
    expect(rows[0]?.estimatedCostUsd).toBe(1);
  });

  test("an unpriced model's runs are counted, never priced, and a running record is not unpriced", () => {
    const rows = aggregate([
      record({ agent_id: "p1", estimated_cost_usd: 0.25 }),
      record({ agent_id: "u1", model: "mock-model", estimated_cost_usd: null }),
      record({ agent_id: "u2", model: "mock-model", estimated_cost_usd: null }),
      record({ agent_id: "r1", estimated_cost_usd: null, outcome: "running", ended_at: null, duration_ms: null, evidence_logged: null }),
      record({ agent_id: "x1", agent_type: "explorer", model: "mock-model", estimated_cost_usd: null }),
    ]);
    expect(rows.map((row) => [row.agentType, row.count, row.estimatedCostUsd, row.unpriced])).toEqual([
      ["oh-my-claudeagent:executor", 4, 0.25, 2],
      ["explorer", 1, 0, 1],
    ]);
  });

  test("a type with only running delegations has no median and no evidence rate", () => {
    const rows = aggregate([record({ outcome: "running", ended_at: null, duration_ms: null, estimated_cost_usd: null, evidence_logged: null })]);
    expect(rows[0]).toMatchObject({ count: 1, medianDurationMs: 0, evidenceRate: 0, unpriced: 0, outcomes: { running: 1, completed: 0, aborted: 0, empty: 0 } });
  });

  test("orders by run count, then by agent type", () => {
    const rows = aggregate([
      record({ agent_type: "b" }),
      record({ agent_type: "c", agent_id: "c1" }),
      record({ agent_type: "c", agent_id: "c2" }),
      record({ agent_type: "a" }),
    ]);
    expect(rows.map((row) => row.agentType)).toEqual(["c", "a", "b"]);
  });

  test("counts the finished delegations that ran a check, and those whose last check passed and were not reopened", () => {
    const checked = { checks_run: 1, checks_failed: 0, last_check_exit: 0, task_id: null, reopened: false };
    const rows = aggregate([
      record({ agent_id: "h1", ...checked }),
      record({ agent_id: "h2", ...checked, checks_run: 3, checks_failed: 1 }),
      record({ agent_id: "f1", ...checked, checks_failed: 1, last_check_exit: 1 }),
      record({ agent_id: "r1", ...checked, reopened: true }),
      record({ agent_id: "b1", ...checked, last_check_exit: null }),
      record({ agent_id: "n1", ...checked, checks_run: 0, last_check_exit: null }),
      record({ agent_id: "o1" }),
      record({ agent_id: "g1", ...checked, outcome: "running", ended_at: null, duration_ms: null, estimated_cost_usd: null, evidence_logged: null }),
    ]);
    expect(rows[0]).toMatchObject({ count: 8, checked: 5, held: 2 });
    expect(heldShare(rows[0] ?? { checked: 0, held: 0 })).toBe(0.4);
  });

  test("a type whose delegations ran no check, or that predate the fields, has no share", () => {
    const rows = aggregate([record({ agent_id: "o1" }), record({ agent_id: "n1", checks_run: 0, checks_failed: 0, last_check_exit: null })]);
    expect(rows[0]).toMatchObject({ checked: 0, held: 0 });
    expect(heldShare({ checked: 0, held: 0 })).toBeNull();
    expect(heldShare({ checked: 4, held: 0 })).toBe(0);
  });
});

describe("taskIdFor", () => {
  const task = (id: string, subject: string, status = "in_progress") => ({ id, subject, status });
  const tasks = [task("1", "Add the parser"), task("2", "Write the docs"), task("3", "Add the parser tests", "pending"), task("4", "  ")];

  test("is the in-progress task whose subject the prompt names", () => {
    expect(taskIdFor("Do this: Write the docs for the parser.", tasks)).toBe("2");
  });

  test("is null when no subject appears, or when the tasks hold none", () => {
    expect(taskIdFor("Refactor the loader", tasks)).toBeNull();
    expect(taskIdFor("Refactor the loader", [])).toBeNull();
  });

  test("is null when two in-progress subjects appear, and an empty subject names nothing", () => {
    expect(taskIdFor("Add the parser and Write the docs", tasks)).toBeNull();
    expect(taskIdFor("anything", [task("4", "")])).toBeNull();
  });

  test("a subject that holds another's names both, so neither matches, unless the longer one is not in progress", () => {
    expect(taskIdFor("Add the parser tests", [task("1", "Add the parser"), task("3", "Add the parser tests")])).toBeNull();
    expect(taskIdFor("Add the parser tests", tasks)).toBe("1");
  });

  test("a completed or pending task is no candidate, so a prompt that quotes a finished blocker still finds its own task", () => {
    const run = [task("1", "Map the auth flow", "completed"), task("2", "Port the parser"), task("3", "Add the migration", "pending")];
    expect(taskIdFor("Port the parser. It builds on Map the auth flow and comes before Add the migration.", run)).toBe("2");
    expect(taskIdFor("Port the parser", [task("2", "Port the parser", "completed")])).toBeNull();
  });
});

describe("reopenedRecord", () => {
  test("is the newest finished record of the task", () => {
    const records = [
      record({ agent_id: "a1", task_id: "2", ended_at: "2026-10-02T12:05:00.000Z" }),
      record({ agent_id: "a2", task_id: "2", ended_at: "2026-10-02T12:09:00.000Z" }),
      record({ agent_id: "a3", task_id: "5", ended_at: "2026-10-02T12:20:00.000Z" }),
      record({ agent_id: "a4", task_id: "2", ended_at: null, duration_ms: null, outcome: "running", started_at: "2026-10-02T12:30:00.000Z" }),
      record({ agent_id: "a5" }),
    ];
    expect(reopenedRecord(records, "2")?.agent_id).toBe("a2");
    expect(reopenedRecord(records, "9")).toBeUndefined();
  });
});
