import { groupTasks, type NativeTask } from "./native-tasks.ts";
import { stagesOf } from "./plan-bar.ts";
import { isRecord } from "./tool-input.ts";
import { formatDuration, formatUsd, type Glyphs } from "./ui-kit.ts";
import { type Piece, TONE_KEYS } from "./visual.ts";

/** What a finished run took. The facts that need its start are null when this process did not see it start. */
export type RunReceipt = {
  /** The tasks done in each stage of the plan, its final task left out. */
  stages: readonly number[];
  blocked: number;
  checks: { passed: number; failed: number } | null;
  agents: number | null;
  durationMs: number | null;
  costUsd: number | null;
};

export type RunStart = { at: number; costUsd: number | null };

export function runReceipt(
  tasks: readonly NativeTask[],
  run: string,
  start: RunStart | undefined,
  end: { at: number; costUsd: number | null; checks: readonly { at: number; exitCode: number; type: string }[]; agents: readonly { startedAt: number }[] },
): RunReceipt {
  const own = tasks.filter((task) => task.run === run);
  const blocked = new Set(groupTasks(tasks).find((group) => group.name === "Blocked")?.tasks.map((task) => task.id) ?? []);
  const stages = stagesOf(own.filter((task) => !task.isFinal)).map((stage) => stage.filter((task) => !blocked.has(task.id)).length);
  const base = { stages, blocked: own.filter((task) => blocked.has(task.id)).length };
  if (start === undefined) return { ...base, checks: null, agents: null, durationMs: null, costUsd: null };
  const checks = end.checks.filter((check) => check.at >= start.at && check.type !== "final_verification");
  const passed = checks.filter((check) => check.exitCode === 0).length;
  return {
    ...base,
    checks: { passed, failed: checks.length - passed },
    agents: end.agents.filter((agent) => agent.startedAt >= start.at).length,
    durationMs: Math.max(0, end.at - start.at),
    costUsd: start.costUsd === null || end.costUsd === null ? null : Math.max(0, end.costUsd - start.costUsd),
  };
}

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const orNull = (value: unknown): value is number | null => value === null || isCount(value);

/** A receipt read back from the transcript, which anyone can edit; undefined unless every part has its shape. */
export function receiptFrom(data: unknown): RunReceipt | undefined {
  if (!isRecord(data)) return undefined;
  const { stages, blocked, checks, agents, durationMs, costUsd } = data;
  if (!Array.isArray(stages) || !stages.every(isCount) || !isCount(blocked) || !orNull(agents) || !orNull(durationMs) || !orNull(costUsd)) return undefined;
  if (checks !== null && !(isRecord(checks) && isCount(checks.passed) && isCount(checks.failed))) return undefined;
  return { stages, blocked, checks: checks === null ? null : { passed: Number(checks.passed), failed: Number(checks.failed) }, agents, durationMs, costUsd };
}

const muted = (text: string): Piece => ({ text, color: TONE_KEYS.muted });
const words = (count: number, noun: string) => `${count === 1 ? noun : `${noun}s`}`;

/** The facts of a run in words, a count bold before what it counts. */
export function receiptFacts({ stages, blocked, checks, agents, durationMs, costUsd }: RunReceipt, g: Glyphs): Piece[] {
  const fact = (value: string, what: string): Piece[] => [{ text: value, bold: true }, ...(what === "" ? [] : [muted(` ${what}`)])];
  const done = stages.reduce((sum, count) => sum + count, 0) + 1;
  const parts: Piece[][] = [
    fact(String(done), words(done, "task")),
    ...(blocked > 0 ? [[{ text: String(blocked), color: TONE_KEYS.fail, bold: true as const }, muted(" blocked")]] : []),
    ...(checks === null || checks.passed + checks.failed === 0 ? [] : [[...fact(String(checks.passed), `${words(checks.passed, "check")} passed`), ...(checks.failed > 0 ? [muted(", "), { text: String(checks.failed), color: TONE_KEYS.fail, bold: true as const }, muted(" failed on the way")] : [])]]),
    ...(agents === null || agents === 0 ? [] : [fact(String(agents), words(agents, "agent"))]),
    ...(durationMs === null ? [] : [fact(formatDuration(durationMs), "")]),
    ...(costUsd === null || costUsd === 0 ? [] : [fact(`~${formatUsd(costUsd)}`, "")]),
  ];
  return parts.flatMap((part, at) => [...(at === 0 ? [] : [muted(` ${g.dot} `)]), ...part]);
}

const STAGE_GAP = 2;
const MAX_SEGMENT = 6;

/** The finished plan as a bar: a segment a task, the stages set apart, the flag at its end. */
export function receiptBar(stages: readonly number[], width: number, g: Glyphs): Piece[] {
  const isAscii = g.tier === "ascii";
  const shown = stages.filter((count) => count > 0);
  const count = shown.reduce((sum, one) => sum + one, 0);
  const flag: Piece = { text: g.final, color: TONE_KEYS.ok };
  if (count === 0) return [flag];
  const gaps = (shown.length - 1) * STAGE_GAP + (count - shown.length);
  const cells = Math.min(MAX_SEGMENT, Math.floor((width - STAGE_GAP - 1 - gaps) / count));
  const bar = (length: number): Piece => ({ text: (isAscii ? "#" : "▆").repeat(Math.max(0, length)), color: TONE_KEYS.ok });
  if (cells < 1) return [bar(Math.min(count, width - STAGE_GAP - 1)), { text: " ".repeat(STAGE_GAP) }, flag];
  return [...shown.flatMap((stage, at) => [...(at === 0 ? [] : [{ text: " ".repeat(STAGE_GAP) }]), ...Array.from({ length: stage }, (_, index) => [...(index === 0 ? [] : [{ text: " " }]), bar(cells)]).flat()]), { text: " ".repeat(STAGE_GAP) }, flag];
}
