import { type MetricsRecord, outcomeOf, parseRecord, parseRecords, recordPath, reopenedRecord, sessionDir, taskIdFor } from "../src/core/metrics.ts";
import { field } from "../src/core/tool-input.ts";
import { inputTokens } from "./agents-tracker.ts";
import type { Features } from "./dispatch.ts";
import { type Host, type State, writeAtomic } from "./host.ts";

type Row = State["agents"][string];
type Link = { task_id: string | null; reopened: boolean };

async function locate(host: Host, agentId: string): Promise<{ root: string; sessionId: string; path: string } | undefined> {
  const [root, sessionId] = await Promise.all([host.session.root(), host.session.id()]);
  const path = recordPath(root, sessionId, agentId);
  if (path === undefined) host.log(`metrics: no record for session ${JSON.stringify(sessionId)} agent ${JSON.stringify(agentId)}`);
  return path === undefined ? undefined : { root, sessionId, path };
}

const write = (host: Host, path: string, record: MetricsRecord) => writeAtomic(host, path, `${JSON.stringify(record, null, 2)}\n`);

const running = (sessionId: string, agentId: string, row: Row, link: Link): MetricsRecord => ({
  session_id: sessionId,
  agent_id: agentId,
  agent_type: row.type,
  model: row.model,
  effort: row.effort,
  started_at: new Date(row.startedAt).toISOString(),
  ended_at: null,
  duration_ms: null,
  input_tokens: 0,
  output_tokens: 0,
  estimated_cost_usd: null,
  outcome: "running",
  evidence_logged: null,
  checks_run: row.checksRun ?? 0,
  checks_failed: row.checksFailed ?? 0,
  last_check_exit: row.lastCheckExit ?? null,
  ...link,
});

async function taskNamed(host: Host, prompt: string): Promise<string | null> {
  const [{ value: tasks }, { value: runs = [] }] = await Promise.all([host.state.tasks.get(), host.state.runs.get()]);
  return taskIdFor(prompt, (tasks?.tasks ?? []).filter((task) => task.run !== "" && runs.includes(task.run)));
}

async function reopen(host: Host, taskId: string): Promise<void> {
  const [root, sessionId] = await Promise.all([host.session.root(), host.session.id()]);
  const dir = sessionDir(root, sessionId);
  if (dir === undefined || !(await host.fs.exists(dir))) return;
  const files = (await host.fs.list(dir)).filter((entry) => entry.kind === "file" && entry.name.endsWith(".json"));
  const texts = await Promise.all(files.map((file) => host.fs.read(`${dir}/${file.name}`).catch(() => undefined)));
  const target = reopenedRecord(parseRecords(texts).records, taskId);
  const path = target === undefined ? undefined : recordPath(root, sessionId, target.agent_id);
  if (target === undefined || path === undefined || target.reopened === true) return;
  await write(host, path, { ...target, reopened: true });
}

async function agentRow(host: Host, agentId: string): Promise<Row | undefined> {
  const row = (await host.state.agents.get()).value?.[agentId];
  if (row === undefined) host.log(`metrics: agent ${agentId} is not tracked`);
  return row;
}

export const metrics: Features = {
  "agent.spawn": {
    async post(host, e, result) {
      if (result.deny !== undefined || result.agentId === undefined) return undefined;
      const [at, row] = await Promise.all([locate(host, result.agentId), agentRow(host, result.agentId)]);
      if (at === undefined || row === undefined || row.teammate) return undefined;
      const earlier = e.resume === undefined || !(await host.fs.exists(at.path)) ? undefined : parseRecord(await host.fs.read(at.path));
      const link: Link = earlier === undefined ? { task_id: await taskNamed(host, e.prompt), reopened: false } : { task_id: earlier.task_id ?? null, reopened: earlier.reopened === true };
      const record = running(at.sessionId, result.agentId, row, link);
      await write(host, at.path, e.resume === undefined ? record : { ...record, input_tokens: row.inputTokens, output_tokens: row.outputTokens });
      return undefined;
    },
  },
  "turn.complete": {
    async post(host, e) {
      if (e.agentId === undefined) return undefined;
      const at = await locate(host, e.agentId);
      if (at === undefined || !(await host.fs.exists(at.path))) return undefined;
      const earlier = parseRecord(await host.fs.read(at.path));
      if (earlier?.outcome !== "running") return undefined;
      const row = await agentRow(host, e.agentId);
      if (row === undefined) {
        // A rewind to before the launch stops the agent and takes its row, and a crowded Agents tab drops one.
        const now = await host.clock.now();
        await write(host, at.path, {
          ...earlier,
          ended_at: new Date(now).toISOString(),
          duration_ms: now - Date.parse(earlier.started_at),
          input_tokens: earlier.input_tokens + (e.usage === undefined ? 0 : inputTokens(e.usage)),
          output_tokens: earlier.output_tokens + (e.usage?.output_tokens ?? 0),
          outcome: outcomeOf(e),
        });
        return undefined;
      }
      if (row.teammate) return undefined;
      const endedAt = row.endedAt ?? (await host.clock.now());
      await write(host, at.path, {
        ...running(at.sessionId, e.agentId, row, { task_id: earlier.task_id ?? null, reopened: earlier.reopened === true }),
        ended_at: new Date(endedAt).toISOString(),
        duration_ms: endedAt - row.startedAt,
        input_tokens: row.inputTokens,
        output_tokens: row.outputTokens,
        // agents-tracker's turn.complete runs first and leaves the agent's final figure on its row.
        estimated_cost_usd: row.costUsd,
        outcome: outcomeOf(e),
        evidence_logged: row.evidenceLogged,
      });
      return undefined;
    },
  },
  "tool.call": {
    async post(host, e, result) {
      if (e.tool !== "TaskUpdate" || e.agentId !== undefined || result.deny !== undefined || result.isError === true) return undefined;
      const change = field(result.result, "statusChange");
      if (field(result.result, "success") === true && field(change, "from") === "completed" && field(change, "to") === "in_progress") await reopen(host, e.taskId);
      return undefined;
    },
  },
};
