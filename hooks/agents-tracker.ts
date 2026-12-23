import type { AgentInfo, TurnUsage } from "claude-code";
import { FORK, lookOf } from "../src/core/agent-type.ts";
import { firstLine, lastLine, toolDetail } from "../src/core/mission.ts";
import { type ShellReceipt, shellReceipt } from "../src/core/receipt.ts";
import { field, inputText, isRecord } from "../src/core/tool-input.ts";
import { fitEnd, glyphs, oneLine } from "../src/core/ui-kit.ts";
import { EVIDENCE_LOG_TOOL, isVerificationCommand, plainCheckType } from "../src/core/verification.ts";
import { redact } from "../src/core/visual.ts";
import { DESCRIPTION_CELLS } from "./agent-rows.ts";
import type { Features } from "./dispatch.ts";
import { type Host, sessionOf, type State, update } from "./host.ts";

type Row = State["agents"][string];
type Lane = State["lanes"][string];
type Page = State["pages"][string];
type Call = Page["calls"][number];
type Status = Row["status"];

const PROMPT_CELLS = 400;
const LINE_CELLS = 200;
const MAX_BRIEF = 8 * 1024;
const MAX_REPLY = 4 * 1024;
const MAX_CALLS = 120;
const MAX_PAGES = 20;
const MAX_PENDING = 500;
// The kept atoms last with the transcript, which keeps at most 100,000 characters a value and
// 400,000 a plugin. Pages, agents and lanes stay at or under 90,000 each, and 50 notices of two
// 200-cell texts are under 30,000, so those four stay under 300,000 and leave room for `runs`'
// few names.
const PAGES_BUDGET = 90_000;
// A row is about 300 characters and its task, and a lane about 1,100 (a 400-cell prompt and three 200-cell lines).
// The cap runs when an agent spawns and when it finishes, so running lanes can still grow by their
// three lines after it; 10,000 below 90,000 leaves room for that on a dozen running agents.
const AGENTS_BUDGET = 80_000;
const LANES_BUDGET = 80_000;
const SHELLS: ReadonlySet<string> = new Set(["Bash", "PowerShell"]);

// A subagent's tool calls as `tool.call` saw them, the most recently calling agent last; the page atom is filled from it.
const calls = new Map<string, Call[]>();
// A call under way, dropped when its `post` runs; one whose `next` rejected never reaches `post`, so
// the agent's `turn.complete` and the cap bound what such calls leave behind.
const underway = new Map<string, { agentId: string; call: Call & { at: number } }>();
const carried = new Map<string, { inputTokens: number; outputTokens: number }>();
// The engine's cost for an agent starts over in a new process, at /resume and at a branch, but not when the
// mod reloads: what a continued agent had cost before, less the figure the engine still holds for it.
const costBefore = new Map<string, number>();

/** Forgets a call under way that will never report its end. */
export const forgetCall = (id: string): boolean => underway.delete(id);

/** An agent's calls in the order they began, those under way last: this process's own, else the ones its page kept. */
export const callsOf = (id: string, page: Page | undefined): readonly Call[] => [
  ...(calls.get(id) ?? page?.calls ?? []),
  ...[...underway.values()].flatMap((one) => (one.agentId === id ? [one.call] : [])),
];

// Secrets are masked before a lane is stored, and the excerpt is cut only after that, so a
// cut can never leave half a key the masks no longer match.
async function masked(host: Host, text: string, cells: number): Promise<string> {
  const g = glyphs((await sessionOf(host)).glyphTier);
  return fitEnd(redact(oneLine(text), "", g.mask).text, cells, g.ellipsis);
}

// A fork copies the loop that spawned it. The main loop runs as the `agent` setting, which
// OMCA's setup makes the orchestrator.
async function forkedFrom(host: Host, parentAgentId: string | undefined): Promise<string | undefined> {
  if (parentAgentId === undefined) {
    const main = (await host.settings.read())["agent"];
    return typeof main === "string" && main !== "" ? main : undefined;
  }
  const parent = (await host.state.agents.get()).value?.[parentAgentId];
  const look = parent === undefined ? undefined : lookOf(parent);
  return look === FORK ? undefined : look;
}

async function maskedText(host: Host, text: string, max: number): Promise<string> {
  const g = glyphs((await sessionOf(host)).glyphTier);
  return redact(text, "", g.mask).text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
}

// Deleting first moves the agent to the newest end, so the cap drops the agent idle longest.
function record(id: string, call: Call): void {
  const kept = calls.get(id) ?? [];
  calls.delete(id);
  calls.set(id, [...kept, call].slice(-MAX_CALLS));
  for (const oldest of calls.keys()) {
    if (calls.size <= MAX_PAGES) break;
    calls.delete(oldest);
  }
}

/** Reads the agent's transcript and keeps its page: the brief, the recorded calls and the latest reply. */
export async function loadPage(host: Host, id: string): Promise<void> {
  const [found, { value: lanes }, { value: stored }, writtenAt] = await Promise.all([
    host.session.transcript({ agentId: id }),
    host.state.lanes.get(),
    host.state.pages.get(),
    host.clock.now(),
  ]);
  const messages = Array.isArray(found) ? found : [];
  const brief = messages.find((message) => message.role === "user" && message.text !== "")?.text;
  const reply = messages.findLast((message) => message.role === "assistant" && message.text !== "")?.text;
  const lane = lanes?.[id];
  // The page being read stays, whichever agents finish meanwhile.
  const openId = (await host.state.agentPage.get()).value?.id;
  // A page kept from before a resume outlives the agent's transcript and the calls this process saw.
  const kept = stored?.[id];
  const page = fitted(
    id,
    !Array.isArray(found) && kept !== undefined
      ? { ...kept, calls: [...(calls.get(id) ?? kept.calls)], reply: await latestReply(host, kept.reply, lane), writtenAt }
      : {
          brief: await maskedText(host, brief ?? lane?.prompt ?? "", MAX_BRIEF),
          source: brief === undefined ? "prompt" : "messages",
          calls: [...(calls.get(id) ?? kept?.calls ?? [])],
          reply: await maskedText(host, reply ?? (lane === undefined ? "" : lane.result || lane.output), MAX_REPLY),
          writtenAt,
        },
  );
  await update(host.state.pages, (pages) => {
    const all = Object.entries(pages ?? {})
      .filter(([key]) => key !== id)
      .sort(([, a], [, b]) => a.writtenAt - b.writtenAt);
    all.push([id, page]);
    while (all.length > MAX_PAGES || sizeOf(Object.fromEntries(all)) > PAGES_BUDGET) {
      const oldest = all.findIndex(([key]) => key !== id && key !== openId);
      const past = oldest === -1 ? all.findIndex(([key]) => key !== id) : oldest;
      if (past === -1) break;
      all.splice(past, 1);
    }
    return Object.fromEntries(all);
  });
}

// A lane holds only the first line of the newest reply, so the kept reply wins while it opens with that line.
async function latestReply(host: Host, kept: string, lane: Lane | undefined): Promise<string> {
  if (lane === undefined || lane.result === "") return kept;
  return (await masked(host, firstLine(kept), LINE_CELLS)) === lane.result ? kept : lane.result;
}

const sizeOf = (value: unknown): number => JSON.stringify(value).length;

// Escapes can make one page's JSON outgrow the budget on its own; its oldest calls go first.
function fitted(id: string, page: Page): Page {
  let calls = page.calls;
  while (calls.length > 0 && sizeOf({ [id]: { ...page, calls } }) > PAGES_BUDGET) calls = calls.slice(1);
  return calls === page.calls ? page : { ...page, calls };
}

function editLane(host: Host, id: string, change: (lane: Lane) => Lane): Promise<void> {
  return update(host.state.lanes, (lanes) => {
    const lane = lanes?.[id];
    if (lanes === undefined || lane === undefined) return lanes;
    const next = change(lane);
    return next === lane ? lanes : { ...lanes, [id]: next };
  });
}

export const inputTokens = (usage: TurnUsage) =>
  usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens;

async function engineCost(host: Host, agentId: string): Promise<number | null> {
  return (await host.agent.list()).find((agent) => agent.id === agentId)?.cost?.usd ?? null;
}

async function carryCost(host: Host, agentId: string, row: Row): Promise<void> {
  costBefore.set(agentId, Math.max(0, (row.costUsd ?? 0) - ((await engineCost(host, agentId)) ?? 0)));
}

/** Claude Code's own estimate for the agent, which the list drops soon after the agent reports; null where the list holds none. */
export async function costOf(host: Host, agentId: string): Promise<number | null> {
  const usd = await engineCost(host, agentId);
  return usd === null ? null : (costBefore.get(agentId) ?? 0) + usd;
}

// Only a check that finished counts: a refused call, an errored result with no exit line, a run sent to the background and an interrupted one are no result.
// A failure a pipe hid from the exit code counts as a failure and stores 1, so it never reads as a pass.
function checkExit(receipt: ShellReceipt | null, isErrored: boolean): number | null {
  if (receipt === null || receipt.state === "stopped") return null;
  if (receipt.state === "pass") return 0;
  return receipt.exitCode ?? (isErrored ? null : 1);
}

function edit(host: Host, id: string, change: (row: Row) => Row): Promise<void> {
  return update(host.state.agents, (agents) => {
    const row = agents?.[id];
    if (agents === undefined || row === undefined || row.endedAt !== null) return agents;
    return { ...agents, [id]: change(row) };
  });
}

async function endAgent(host: Host, id: string, status: Status, usage: TurnUsage | undefined, at: number): Promise<void> {
  const before = carried.get(id);
  carried.delete(id);
  const costUsd = await costOf(host, id);
  await edit(host, id, (row) => ({
    ...row,
    costUsd: costUsd ?? row.costUsd,
    ...(row.teammate ? { status: "idle" as const } : { status, endedAt: at }),
    ...(usage === undefined
      ? {}
      : {
          inputTokens: (before?.inputTokens ?? 0) + inputTokens(usage),
          outputTokens: (before?.outputTokens ?? 0) + usage.output_tokens,
        }),
  }));
}

const LISTED_STATUS: Readonly<Record<string, Status>> = { completed: "answer", failed: "error", killed: "aborted" };
const LISTED_OPEN: Readonly<Record<string, Status>> = { running: "running", idle: "idle", waiting: "waiting", pending: "pending" };

export async function reconcile(host: Host, listed: readonly AgentInfo[], at: number): Promise<void> {
  await update(host.state.agents, (agents) => {
    if (agents === undefined) return agents;
    const changed = Object.entries(agents).flatMap(([id, row]) => {
      if (row.endedAt !== null) return [];
      const info = listed.find((agent) => agent.id === id);
      const open = info === undefined ? undefined : LISTED_OPEN[info.status];
      if (open !== undefined) return open === row.status ? [] : [[id, { ...row, status: open }] as const];
      // An agent the engine no longer lists may have stopped long before this, with Claude Code itself.
      if (info === undefined) return [[id, { ...row, status: "gone", endedAt: row.activeAt ?? row.startedAt }] as const];
      return [[id, { ...row, status: LISTED_STATUS[info.status] ?? "gone", endedAt: at }] as const];
    });
    return changed.length === 0 ? agents : { ...agents, ...Object.fromEntries(changed) };
  });
}

// Every open row stays; finished rows join newest first while both atoms keep within their budgets.
function finishedPast(agents: State["agents"], lanes: State["lanes"]): Set<string> {
  const entry = (id: string, value: unknown) => (value === undefined ? 0 : sizeOf(id) + sizeOf(value) + 2);
  const open = Object.entries(agents).filter(([, row]) => row.endedAt === null);
  let rows = open.reduce((sum, [id, row]) => sum + entry(id, row), 2);
  let laneSize = open.reduce((sum, [id]) => sum + entry(id, lanes[id]), 2);
  const past = new Set<string>();
  const finished = Object.entries(agents)
    .filter(([, row]) => row.endedAt !== null)
    .sort(([, a], [, b]) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
  for (const [id, row] of finished) {
    rows += entry(id, row);
    laneSize += entry(id, lanes[id]);
    if (past.size > 0 || rows > AGENTS_BUDGET || laneSize > LANES_BUDGET) past.add(id);
  }
  return past;
}

async function cap(host: Host): Promise<void> {
  const [{ value: agents = {} }, { value: lanes = {} }] = await Promise.all([host.state.agents.get(), host.state.lanes.get()]);
  const past = finishedPast(agents, lanes);
  if (past.size === 0) return;
  const without = <T>(all: Readonly<Record<string, T>> | undefined) => all && Object.fromEntries(Object.entries(all).filter(([id]) => !past.has(id)));
  await update(host.state.agents, without);
  await update(host.state.lanes, without);
}

/** Ends the rows a resume brought back whose agents the engine no longer lists. */
export async function settle(host: Host): Promise<void> {
  await reconcile(host, await host.agent.list(), await host.clock.now());
}

/** `restored` with each agent it names as `live` holds it. */
export const withLive = <T extends object>(restored: T, live: T | undefined): T =>
  live === undefined ? restored : Object.assign({}, restored, Object.fromEntries(Object.entries(live).filter(([id]) => Object.hasOwn(restored, id))));

/**
 * A rewind restores the row, lane and page an agent had at that message, though it has worked on since,
 * so this process's own entry is written back, in a write the transcript keeps. A resume or a branch
 * has no previous value, and an agent that runs on through it starts over in the engine's cost.
 */
export async function keepLive(host: Host, key: string, previous: unknown): Promise<void> {
  if (key === "agents" && previous === undefined) {
    const { value: agents = {} } = await host.state.agents.get();
    await Promise.all(Object.entries(agents).flatMap(([id, row]) => (row.endedAt === null ? [carryCost(host, id, row)] : [])));
  }
  if ((key !== "agents" && key !== "lanes" && key !== "pages") || !isKeptShape(key, previous)) return;
  await update(host.state[key] as Host["state"]["agents"], (restored) => restored && withLive(restored, previous as State["agents"]));
}

type Check = (value: unknown) => boolean;
const isText: Check = (value) => typeof value === "string";
const isCount: Check = (value) => typeof value === "number";
const isFlag: Check = (value) => typeof value === "boolean";
const orNull = (is: Check): Check => (value) => value === null || is(value);
const oneOf = (...values: readonly unknown[]): Check => (value) => values.includes(value);
const shaped = (fields: Readonly<Record<string, Check>>): Check => (value) =>
  isRecord(value) && Object.entries(fields).every(([name, is]) => is(value[name]));
const recordOf = (is: Check): Check => (value) => isRecord(value) && Object.values(value).every(is);
const ENDED = ["answer", "aborted", "refusal", "error", "gone"] as const;

const KEPT: Readonly<Record<string, Check>> = {
  agents: recordOf(
    shaped({
      type: isText,
      forkOf: (value) => value === undefined || isText(value),
      description: isText,
      model: isText,
      effort: (value) => value === null || isCount(value) || oneOf("low", "medium", "high", "xhigh", "max")(value),
      startedAt: isCount,
      activeAt: (value) => value === undefined || isCount(value),
      endedAt: orNull(isCount),
      inputTokens: isCount,
      outputTokens: isCount,
      costUsd: orNull(isCount),
      status: oneOf("running", "idle", "waiting", "pending", ...ENDED),
      teammate: isFlag,
      evidenceLogged: isFlag,
      checksRun: (value) => value === undefined || isCount(value),
      checksFailed: (value) => value === undefined || isCount(value),
      lastCheckExit: (value) => value === undefined || value === null || isCount(value),
    }),
  ),
  lanes: recordOf(
    shaped({ prompt: isText, calls: isCount, tool: orNull(shaped({ name: isText, detail: isText })), output: isText, result: isText }),
  ),
  pages: recordOf(
    shaped({
      brief: isText,
      source: oneOf("messages", "prompt"),
      calls: (value) =>
        Array.isArray(value) && value.every(shaped({ tool: isText, summary: isText, ok: orNull(isFlag), durationMs: orNull(isCount), at: (at) => at === undefined || isCount(at) })),
      reply: isText,
      writtenAt: isCount,
    }),
  ),
  notices: recordOf(
    shaped({
      type: isText,
      description: isText,
      status: oneOf(...ENDED),
      durationMs: orNull(isCount),
      calls: isCount,
      tokens: isCount,
      result: isText,
    }),
  ),
  runs: (value) => Array.isArray(value) && value.every(isText),
};

/** Whether a value written to a kept atom from outside OMCA, as a resume restores it, has that atom's shape. */
export const isKeptShape = (key: string, value: unknown): boolean => KEPT[key]?.(value) === true;

export const agentsTracker: Features = {
  "session.start": {
    async post(host) {
      await settle(host);
      return undefined;
    },
  },
  "agent.spawn": {
    async post(host, e, result) {
      if (result.deny !== undefined || result.agentId === undefined) return undefined;
      const { agentId, model } = result;
      const resumed = e.resume === undefined ? undefined : (await host.state.agents.get()).value?.[agentId];
      if (resumed !== undefined) {
        carried.set(agentId, { inputTokens: resumed.inputTokens, outputTokens: resumed.outputTokens });
        await carryCost(host, agentId, resumed);
        const page = (await host.state.pages.get()).value?.[agentId];
        if (!calls.has(agentId) && page !== undefined) calls.set(agentId, [...page.calls]);
        await update(host.state.agents, (agents) => {
          const row = agents?.[agentId];
          return row === undefined ? agents : { ...agents, [agentId]: { ...row, status: "running", endedAt: null } };
        });
        await editLane(host, agentId, (lane) => ({ ...lane, tool: null, output: "", result: "" }));
        return undefined;
      }
      const startedAt = await host.clock.now();
      const forkOf = e.subagentType === FORK ? await forkedFrom(host, e.parentAgentId) : undefined;
      const description = await masked(host, e.description, DESCRIPTION_CELLS);
      try {
        await update(host.state.agents, (agents) => ({
          ...agents,
          [agentId]: {
            type: e.subagentType,
            ...(forkOf === undefined ? {} : { forkOf }),
            description,
            model,
            effort: null,
            startedAt,
            endedAt: null,
            inputTokens: 0,
            outputTokens: 0,
            costUsd: null,
            status: "running",
            teammate: e.isTeammate === true,
            evidenceLogged: false,
            checksRun: 0,
            checksFailed: 0,
            lastCheckExit: null,
          },
        }));
        const prompt = await masked(host, e.prompt, PROMPT_CELLS);
        await update(host.state.lanes, (lanes) => ({
          ...lanes,
          [agentId]: { prompt, calls: 0, tool: null, output: "", result: "" },
        }));
      } finally {
        await cap(host);
      }
      return undefined;
    },
  },
  "turn.complete": {
    async post(host, e) {
      if (e.agentId === undefined) return undefined;
      try {
        await endAgent(host, e.agentId, e.reason, e.usage, await host.clock.now());
        const result = await masked(host, firstLine(e.answer), LINE_CELLS);
        await editLane(host, e.agentId, (lane) => ({ ...lane, tool: null, result }));
        for (const [callId, call] of underway) if (call.agentId === e.agentId) underway.delete(callId);
        await loadPage(host, e.agentId);
      } finally {
        await cap(host);
      }
      return undefined;
    },
  },
  "tool.call": {
    async pre(host, e) {
      if (e.agentId === undefined) return undefined;
      const [at, root] = await Promise.all([host.clock.now(), host.session.root()]);
      const call = { tool: e.tool, summary: "", ok: null, durationMs: null, at };
      underway.set(e.tool_use_id, { agentId: e.agentId, call });
      call.summary = await masked(host, toolDetail(e.tool, e, root), LINE_CELLS);
      for (const oldest of underway.keys()) {
        if (underway.size <= MAX_PENDING) break;
        underway.delete(oldest);
      }
      return undefined;
    },
    async post(host, e, result) {
      const { agentId } = e;
      if (agentId === undefined) return undefined;
      const [now, root] = await Promise.all([host.clock.now(), host.session.root()]);
      const began = underway.get(e.tool_use_id)?.call.at;
      underway.delete(e.tool_use_id);
      const ok = result.deny === undefined && result.isError !== true;
      record(agentId, {
        tool: e.tool,
        summary: await masked(host, toolDetail(e.tool, e, root), LINE_CELLS),
        ok,
        durationMs: began === undefined ? null : now - began,
        ...(began === undefined ? {} : { at: began }),
      });
      if (ok && e.tool === EVIDENCE_LOG_TOOL) await edit(host, agentId, (row) => ({ ...row, evidenceLogged: true }));
      if (result.deny === undefined && SHELLS.has(e.tool) && isVerificationCommand(inputText(e, "command"))) {
        const isErrored = result.isError === true;
        const isRunning = typeof field(result.result, "backgroundTaskId") === "string" || field(result.result, "backgroundedForAgentReport") === true;
        const receipt = shellReceipt({
          tool: e.tool,
          input: e,
          isRunning,
          isErrored,
          isInterrupted: field(result.result, "interrupted") === true,
          output: isErrored ? result.text : result.result,
        });
        const exit = checkExit(receipt, isErrored);
        // The server's verification recorder logs a plain check that finished with a known exit code.
        const isLogged = receipt !== null && receipt.exitCode !== null && plainCheckType(receipt.command) !== null;
        if (exit !== null) {
          await edit(host, agentId, (row) => ({
            ...row,
            checksRun: (row.checksRun ?? 0) + 1,
            checksFailed: (row.checksFailed ?? 0) + (exit === 0 ? 0 : 1),
            lastCheckExit: exit,
            ...(isLogged && { evidenceLogged: true }),
          }));
        }
      }
      return undefined;
    },
  },
  "turn.step": {
    async post(host, e, result) {
      if (e.agentId === undefined) return undefined;
      const { usage } = result;
      const [costUsd, activeAt] = await Promise.all([costOf(host, e.agentId), host.clock.now()]);
      await edit(host, e.agentId, (row) => ({
        ...row,
        status: "running",
        activeAt,
        effort: e.effort ?? row.effort,
        inputTokens: row.inputTokens + (usage === null ? 0 : inputTokens(usage)),
        outputTokens: row.outputTokens + (usage?.output_tokens ?? 0),
        costUsd: costUsd ?? row.costUsd,
      }));
      const last = result.toolUses.at(-1);
      const [detail, output] = await Promise.all([
        last === undefined ? undefined : host.session.root().then((root) => masked(host, toolDetail(last.name, last.input, root), LINE_CELLS)),
        masked(host, lastLine(result.answer), LINE_CELLS),
      ]);
      const names = result.toolUses.map((use) => use.name);
      await editLane(host, e.agentId, (lane) => {
        if (names.length === 0 && output === "" && lane.tool === null) return lane;
        return {
          ...lane,
          calls: lane.calls + names.length,
          tool: last === undefined || detail === undefined ? null : { name: last.name, detail },
          output: output === "" ? lane.output : output,
        };
      });
      return undefined;
    },
  },
};
