import { isSafeId } from "./session-id.ts";
import { isRecord } from "./tool-input.ts";

export const METRICS_DIR = ".omca/metrics";

const OUTCOMES = ["running", "completed", "aborted", "empty"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export type MetricsRecord = {
  session_id: string;
  agent_id: string;
  agent_type: string;
  model: string;
  effort: string | number | null;
  started_at: string;
  ended_at: string | null;
  duration_ms: number | null;
  input_tokens: number;
  output_tokens: number;
  estimated_cost_usd: number | null;
  outcome: Outcome;
  evidence_logged: boolean | null;
  /** Absent from a record written before the outcome fields; a reader treats absent as unknown. */
  checks_run?: number;
  checks_failed?: number;
  last_check_exit?: number | null;
  task_id?: string | null;
  reopened?: boolean;
};

export type StatsRow = {
  agentType: string;
  count: number;
  medianDurationMs: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  unpriced: number;
  outcomes: Record<Outcome, number>;
  evidenceRate: number;
  /** Finished delegations that ran at least one check. */
  checked: number;
  /** Of those, the ones whose last check passed and that were not reopened. */
  held: number;
};

/** The record's path, or undefined when either id could leave the metrics directory. */
export function recordPath(root: string, sessionId: string, agentId: string): string | undefined {
  if (!isSafeId(sessionId) || !isSafeId(agentId)) return undefined;
  return `${root}/${METRICS_DIR}/${sessionId}/${agentId}.json`;
}

/** The session's record directory, or undefined when the id could leave the metrics directory. */
export function sessionDir(root: string, sessionId: string): string | undefined {
  return isSafeId(sessionId) ? `${root}/${METRICS_DIR}/${sessionId}` : undefined;
}

export function outcomeOf(turn: { isAborted: boolean; answer: string }): Exclude<Outcome, "running"> {
  if (turn.isAborted) return "aborted";
  return turn.answer.trim() === "" ? "empty" : "completed";
}

const isCount = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0;
const isTime = (value: unknown) => typeof value === "string" && !Number.isNaN(Date.parse(value));
const isOutcome = (value: unknown): value is Outcome => OUTCOMES.some((outcome) => outcome === value);

export function parseRecord(text: string): MetricsRecord | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(data)) return undefined;
  const r = data;
  const isValid =
    typeof r["session_id"] === "string" &&
    typeof r["agent_id"] === "string" &&
    typeof r["agent_type"] === "string" &&
    r["agent_type"] !== "" &&
    typeof r["model"] === "string" &&
    (r["effort"] === null || typeof r["effort"] === "string" || typeof r["effort"] === "number") &&
    isTime(r["started_at"]) &&
    (r["ended_at"] === null || isTime(r["ended_at"])) &&
    (r["duration_ms"] === null || isCount(r["duration_ms"])) &&
    isCount(r["input_tokens"]) &&
    isCount(r["output_tokens"]) &&
    (r["estimated_cost_usd"] === null || (typeof r["estimated_cost_usd"] === "number" && r["estimated_cost_usd"] >= 0)) &&
    isOutcome(r["outcome"]) &&
    (r["evidence_logged"] === null || typeof r["evidence_logged"] === "boolean") &&
    (r["checks_run"] === undefined || isCount(r["checks_run"])) &&
    (r["checks_failed"] === undefined || isCount(r["checks_failed"])) &&
    (r["last_check_exit"] === undefined || r["last_check_exit"] === null || isCount(r["last_check_exit"])) &&
    (r["task_id"] === undefined || r["task_id"] === null || typeof r["task_id"] === "string") &&
    (r["reopened"] === undefined || typeof r["reopened"] === "boolean");
  return isValid ? (data as MetricsRecord) : undefined;
}

/** Parses each record's text, undefined for one that could not be read, and counts what it skipped. */
export function parseRecords(texts: readonly (string | undefined)[]): { records: MetricsRecord[]; skipped: number } {
  const records = texts.flatMap((text) => {
    const record = text === undefined ? undefined : parseRecord(text);
    return record === undefined ? [] : [record];
  });
  return { records, skipped: texts.length - records.length };
}

/** The id of the one in-progress task whose subject the spawn prompt names, or null when none or several do. */
export function taskIdFor(prompt: string, tasks: readonly { id: string; subject: string; status: string }[]): string | null {
  const named = tasks.filter((task) => task.status === "in_progress" && task.subject.trim() !== "" && prompt.includes(task.subject.trim()));
  return named.length === 1 ? (named[0]?.id ?? null) : null;
}

/** The newest finished record of a task, the one a task set back to in progress reopens. */
export function reopenedRecord(records: readonly MetricsRecord[], taskId: string): MetricsRecord | undefined {
  const endedAt = (record: MetricsRecord) => Date.parse(record.ended_at ?? record.started_at);
  return records
    .filter((record) => record.outcome !== "running" && record.task_id === taskId)
    .toSorted((a, b) => endedAt(b) - endedAt(a) || b.agent_id.localeCompare(a.agent_id))[0];
}

const ranChecks = (record: MetricsRecord) => (record.checks_run ?? 0) > 0;
const isHeld = (record: MetricsRecord) => record.last_check_exit === 0 && record.reopened !== true;

/** The share of a row's checked delegations that held, or null when none ran a check. */
export const heldShare = (row: Pick<StatsRow, "checked" | "held">): number | null => (row.checked === 0 ? null : row.held / row.checked);

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

// Costs are summed in whole units of 1e-8 dollar, so a total does not pick up float noise.
const UNITS_PER_USD = 1e8;

export function aggregate(records: readonly MetricsRecord[]): StatsRow[] {
  const groups = new Map<string, MetricsRecord[]>();
  for (const record of records) {
    const group = groups.get(record.agent_type);
    if (group === undefined) groups.set(record.agent_type, [record]);
    else group.push(record);
  }
  return [...groups]
    .map(([agentType, group]): StatsRow => {
      const finished = group.filter((record) => record.outcome !== "running");
      const priced = finished.filter((record) => record.estimated_cost_usd !== null);
      const checked = finished.filter(ranChecks);
      const units = priced.reduce((sum, record) => sum + Math.round((record.estimated_cost_usd ?? 0) * UNITS_PER_USD), 0);
      const outcomes = { running: 0, completed: 0, aborted: 0, empty: 0 };
      for (const record of group) outcomes[record.outcome] += 1;
      return {
        agentType,
        count: group.length,
        medianDurationMs: median(finished.flatMap((record) => (record.duration_ms === null ? [] : [record.duration_ms]))),
        inputTokens: group.reduce((sum, record) => sum + record.input_tokens, 0),
        outputTokens: group.reduce((sum, record) => sum + record.output_tokens, 0),
        estimatedCostUsd: units / UNITS_PER_USD,
        unpriced: finished.length - priced.length,
        outcomes,
        evidenceRate: finished.length === 0 ? 0 : finished.filter((record) => record.evidence_logged === true).length / finished.length,
        checked: checked.length,
        held: checked.filter(isHeld).length,
      };
    })
    .sort((a, b) => b.count - a.count || a.agentType.localeCompare(b.agentType));
}
