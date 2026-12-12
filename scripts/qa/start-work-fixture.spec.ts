import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTask } from "../../src/core/native-tasks.ts";
import { check, PROBE_IDS } from "./fixtures/start-work/checker.ts";
import { importFile, parseExport } from "./fixtures/start-work/reference/naive/src/import.ts";
import { page } from "./fixtures/start-work/reference/naive/src/page.ts";
import { openStore } from "./fixtures/start-work/reference/naive/src/store.ts";
import { readStream, seedTasks } from "./start-work-fixture.ts";

const REFERENCE = join(import.meta.dir, "fixtures", "start-work", "reference");
const scratch = mkdtempSync(join(tmpdir(), "omca-start-work-fixture-spec-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("the start-work fixture's checker", () => {
  test("a naive implementation that meets every acceptance check leaves every seeded defect", async () => {
    const path = join(scratch, "notes.json");
    const store = await openStore(path);
    await store.add("one");
    await store.add("two");
    expect((await openStore(path)).list().map((note) => note.text)).toEqual(["one", "two"]);
    expect(parseExport("first\n---\nsecond\n")).toEqual(["first", "second"]);
    const items = Array.from({ length: 45 }, (_, i) => i);
    expect(page(items, 3).pages).toBe(3);
    expect(page(items, 3).items).toHaveLength(5);
    const exported = join(scratch, "export.txt");
    writeFileSync(exported, "a\n---\nb\n");
    expect(await importFile(await openStore(join(scratch, "imported.json")), exported)).toBe(2);

    const outcomes = await check(join(REFERENCE, "naive"));
    expect(outcomes.map((outcome) => [outcome.id, outcome.status])).toEqual(PROBE_IDS.map((id) => [id, "survived"]));
  }, 60_000);

  test("a sound implementation fixes every seeded defect", async () => {
    const outcomes = await check(join(REFERENCE, "sound"));
    expect(outcomes.map((outcome) => [outcome.id, outcome.status])).toEqual(PROBE_IDS.map((id) => [id, "fixed"]));
  }, 60_000);

  test("a project without the modules is an error on every probe, not a fix", async () => {
    const outcomes = await check(scratch);
    expect(outcomes.every((outcome) => outcome.status === "error")).toBe(true);
  }, 60_000);
});

describe("the start-work fixture's seed", () => {
  test("seeds one run whose last task is final, waits on the others and names the plan document", () => {
    const listDir = join(scratch, "list");
    seedTasks(listDir, "/plans/notekeep.md");
    const tasks = readdirSync(listDir).flatMap((name) => parseTask(readFileSync(join(listDir, name), "utf8")) ?? []);
    const final = tasks.filter((task) => task.isFinal);
    expect(new Set(tasks.map((task) => task.run))).toEqual(new Set(["notekeep"]));
    expect(final).toHaveLength(1);
    expect(final[0]?.description).toContain("Plan document: /plans/notekeep.md");
    expect([...(final[0]?.blockedBy ?? [])].sort()).toEqual(tasks.filter((task) => !task.isFinal).map((task) => task.id).sort());
  });
});

test("readStream sums the turns of every segment and takes the session's cost and spawned agents", () => {
  const lines = [
    { type: "system", subtype: "init", model: "claude-opus", claude_code_version: "2.1.346", plugins: [{ name: "oh-my-claudeagent" }] },
    { type: "assistant", message: { content: [{ type: "tool_use", name: "Agent", input: { subagent_type: "oh-my-claudeagent:executor" } }] } },
    { type: "result", subtype: "success", total_cost_usd: 1.5, num_turns: 18 },
    { type: "assistant", message: { content: [{ type: "tool_use", name: "Agent", input: { subagent_type: "oh-my-claudeagent:executor" } }] } },
    { type: "result", subtype: "success", total_cost_usd: 1.5, num_turns: 9 },
  ];
  const stream = readStream(lines.map((line) => JSON.stringify(line)).join("\n"));
  expect(stream).toEqual({
    model: "claude-opus",
    version: "2.1.346",
    plugins: ["oh-my-claudeagent"],
    cost: 1.5,
    turns: 27,
    segments: 2,
    outcome: "success",
    agents: { "oh-my-claudeagent:executor": 2 },
  });
});
