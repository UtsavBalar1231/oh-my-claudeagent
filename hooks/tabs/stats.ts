import type { RenderElement } from "claude-code";
import { RENAMES } from "../../src/core/agent-names.ts";
import { aggregate, heldShare, type MetricsRecord, METRICS_DIR, parseRecords } from "../../src/core/metrics.ts";
import { isSafeId } from "../../src/core/session-id.ts";
import { agentGlyph, COLUMN_GAP, displayWidth, fitEnd, formatDuration, formatTokens, formatUsd, KEYS, padEnd, padStart, shortType } from "../../src/core/ui-kit.ts";
import { agentKey, columnRows, fitPieces, type Piece, TONE_KEYS } from "../../src/core/visual.ts";
import { type Host, reason, type State, update } from "../host.ts";
import type { Subcommand } from "../omca-router.ts";
import { blanks, noticeRow, open, type TabView, type View } from "../pane.ts";
import type { Unit } from "../regions.ts";
import { blankUnit, Keys, label, muted, Page, Section, spaced, spaces } from "../rows.ts";
import { Line } from "../ui.ts";
import { Empty } from "./empty.ts";

type Stats = State["stats"];
type StatsRow = Stats["rows"][number];

const NAME_CELLS = 16;
const BODY = "stats-body";
// The chart never needs more columns than the widest body holds.
const TURNS_KEPT = 200;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const finished = (row: StatsRow) => row.outcomes.completed + row.outcomes.aborted + row.outcomes.empty;

async function readRecords(host: Host, dir: string): Promise<{ records: MetricsRecord[]; sessions: number; skipped: number }> {
  if (!(await host.fs.exists(dir))) return { records: [], sessions: 0, skipped: 0 };
  const sessions = (await host.fs.list(dir)).filter((entry) => entry.kind === "dir" && isSafeId(entry.name));
  const perSession = await Promise.all(
    sessions.map(async ({ name }) => {
      const files = (await host.fs.list(`${dir}/${name}`)).filter((entry) => entry.kind === "file" && entry.name.endsWith(".json"));
      return parseRecords(await Promise.all(files.map((file) => host.fs.read(`${dir}/${name}/${file.name}`).catch(() => undefined))));
    }),
  );
  return {
    records: perSession.flatMap((parsed) => parsed.records),
    sessions: perSession.filter((parsed) => parsed.records.length > 0).length,
    skipped: perSession.reduce((sum, parsed) => sum + parsed.skipped, 0),
  };
}

const ID_PREFIX = "oh-my-claudeagent:";
const CURRENT_NAMES = new Map<string, string>(Object.entries(RENAMES.agents));

function currentName(record: MetricsRecord): MetricsRecord {
  if (!record.agent_type.startsWith(ID_PREFIX)) return record;
  const next = CURRENT_NAMES.get(record.agent_type.slice(ID_PREFIX.length));
  return next === undefined ? record : { ...record, agent_type: `${ID_PREFIX}${next}` };
}

function turnsOf(records: readonly MetricsRecord[]): Stats["turns"] {
  return records
    .filter((record) => record.outcome !== "running")
    .toSorted((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at) || a.agent_id.localeCompare(b.agent_id))
    .slice(-TURNS_KEPT)
    .map((record) => ({ agentType: record.agent_type, tokens: record.input_tokens + record.output_tokens }));
}

// The read time alone never counts as a change, so an unchanged read writes nothing.
const store = (host: Host, next: Stats) =>
  update(host.state.stats, (value) =>
    value !== undefined && JSON.stringify({ ...value, readAt: 0 }) === JSON.stringify({ ...next, readAt: 0 }) ? value : next,
  );

export async function load(host: Host): Promise<void> {
  const [root, readAt] = await Promise.all([host.session.root(), host.clock.now()]);
  const base = { readAt };
  try {
    const read = await readRecords(host, `${root}/${METRICS_DIR}`);
    const { sessions, skipped } = read;
    const records = read.records.map(currentName);
    await store(host, { ...base, rows: aggregate(records), turns: turnsOf(records), sessions, skipped, error: null });
  } catch (error) {
    await store(host, {
      ...base,
      rows: [],
      turns: [],
      sessions: 0,
      skipped: 0,
      error: `Could not read ${METRICS_DIR}: ${reason(error)}`,
    });
  }
}

export const command: Subcommand = async (host, e, _args, isFull) => {
  await load(host);
  return open(host, e, "stats", isFull);
};

// Read-only roles never run the checks that log evidence, so a run of theirs without one says nothing.
const CHECKING_ROLES: ReadonlySet<string> = new Set(["executor", "build-fixer"]);
const MAX_ADVICE = 3;
const BAR = "▆";
const MIN_BAR = 8;
const RUNS_CELLS = 8;
const TIME_CELLS = 8;
const VALUE_CELLS = 8;
const CHART_ROWS = 5;
const MIN_CHART_ROWS = 2;

/** What the bars measure: the money where Claude Code priced any of it, else the tokens. */
type Measure = { of: (row: StatsRow) => number; text: (row: StatsRow) => string };

const tokensOf = (row: StatsRow) => row.inputTokens + row.outputTokens;
const isPriced = (row: StatsRow) => finished(row) > row.unpriced;

function measureOf(rows: readonly StatsRow[]): Measure {
  if (!rows.some((row) => row.estimatedCostUsd > 0)) return { of: tokensOf, text: (row) => formatTokens(tokensOf(row)) };
  return { of: (row) => row.estimatedCostUsd, text: (row) => (isPriced(row) ? `${formatUsd(row.estimatedCostUsd)}${row.unpriced > 0 ? "+" : ""}` : "no cost") };
}

// One agent's share as a bar, then the figure it stands for, its runs and how long one usually takes, as many as leave the bar room.
function agentRows(view: View, rows: readonly StatsRow[], measure: Measure): RenderElement[] {
  const { kit, g, width } = view;
  const name = Math.min(NAME_CELLS, Math.max(...rows.map((row) => displayWidth(shortType(row.agentType)))));
  const most = Math.max(0, ...rows.map(measure.of));
  const left = 2 + name + COLUMN_GAP;
  const facts = [RUNS_CELLS + TIME_CELLS, RUNS_CELLS, 0].find((cells) => width - left - VALUE_CELLS - cells >= MIN_BAR) ?? 0;
  const room = Math.max(1, width - left - VALUE_CELLS - facts);
  return rows.map((row) => {
    const color = agentKey(row.agentType);
    const value = measure.of(row);
    const cells = most <= 0 || value <= 0 ? 0 : Math.max(1, Math.round((value / most) * room));
    const pieces: Piece[] = [
      { text: `${agentGlyph(row.agentType, g)} `, color },
      { text: padEnd(fitEnd(shortType(row.agentType), name, g.ellipsis), name + COLUMN_GAP) },
      ...(view.isSpoken ? [] : [{ text: (view.isAscii ? "#" : BAR).repeat(cells), color }, spaces(room - cells)]),
      { text: padStart(measure.text(row), VALUE_CELLS), bold: true },
      ...(facts >= RUNS_CELLS ? [muted(padStart(plural(row.count, "run"), RUNS_CELLS))] : []),
      ...(facts > RUNS_CELLS ? [muted(padStart(finished(row) === 0 ? "running" : formatDuration(row.medianDurationMs), TIME_CELLS))] : []),
    ];
    return Line(kit, pieces);
  });
}

/** What the numbers say to change, the most runs affected first. */
function adviceOf(rows: readonly StatsRow[]): { agentType: string; text: string; runs: number }[] {
  return rows
    .flatMap((row) => {
      const done = finished(row);
      const share = heldShare(row);
      const slipped = share === null ? 0 : Math.round(row.checked * (1 - share));
      const unchecked = CHECKING_ROLES.has(shortType(row.agentType)) ? Math.round(done * (1 - row.evidenceRate)) : 0;
      return [
        { agentType: row.agentType, runs: slipped, text: `ended ${slipped} of ${plural(row.checked, "checked run")} on a failing check, or was sent back` },
        { agentType: row.agentType, runs: unchecked, text: `finished ${unchecked} of ${plural(done, "run")} without logging a check` },
        { agentType: row.agentType, runs: row.outcomes.aborted, text: `was stopped in ${row.outcomes.aborted} of ${plural(done, "run")}` },
        { agentType: row.agentType, runs: row.outcomes.empty, text: `came back with nothing in ${row.outcomes.empty} of ${plural(done, "run")}` },
      ];
    })
    .filter(({ runs }) => runs > 0)
    .sort((a, b) => b.runs - a.runs)
    .slice(0, MAX_ADVICE);
}

function headline(view: View, stats: Stats): RenderElement {
  const { g, kit, width } = view;
  const runs = stats.rows.reduce((sum, row) => sum + row.count, 0);
  const live = stats.rows.reduce((sum, row) => sum + row.outcomes.running, 0);
  const cost = stats.rows.reduce((sum, row) => sum + row.estimatedCostUsd, 0);
  const total = cost > 0 ? `${formatUsd(cost)}${stats.rows.some((row) => row.unpriced > 0) ? "+" : ""}` : `${formatTokens(stats.rows.reduce((sum, row) => sum + tokensOf(row), 0))} tokens`;
  const facts = [`${plural(runs, "agent run")} in ${plural(stats.sessions, "session")}`, ...(live > 0 ? [`${live} running`] : []), ...(stats.skipped > 0 ? [`${plural(stats.skipped, "record")} unreadable`] : [])];
  return Line(kit, fitPieces([label(total), muted(`  ${facts.join(` ${g.dot} `)}`)], width, g.ellipsis));
}

const one = (element: RenderElement): Unit => ({ element, rows: 1 });

function chart(view: View, stats: Stats, height: number): Unit[] {
  const shown = stats.turns.slice(-Math.max(1, Math.floor((view.width + 1) / 2)));
  const peak = Math.max(...shown.map((turn) => turn.tokens));
  const rows = columnRows(shown.map((turn) => ({ value: turn.tokens, color: agentKey(turn.agentType) })), height, view.isAscii);
  return [one(Section(view, "Tokens per run", `most ${formatTokens(peak)}`)), ...rows.map((row) => one(Line(view.kit, row)))];
}

export const view: TabView = async (host, view) => {
  const stats = (await host.state.stats.get()).value;
  const words = { loading: "Reading the agent records", empty: "" };
  const keys = (status: readonly string[] = []) => Keys(view, "stats-keys", [{ hotkey: KEYS.reload, label: "Reload", work: () => load(host) }], status);
  if (stats === undefined) return [noticeRow(view, { kind: "loading" }, words)];
  if (stats.error !== null) return [noticeRow(view, { kind: "error", reason: stats.error }, words), keys()];
  if (stats.rows.length === 0) return [...Empty(host, view, "No runs yet", "Once agents have worked here, this shows what each one costs, how long it takes and whether its work held up."), ...(stats.skipped > 0 ? [Line(view.kit, [muted(`${plural(stats.skipped, "record")} unreadable`)])] : [])];
  const measure = measureOf(stats.rows);
  const ranked = stats.rows.toSorted((a, b) => measure.of(b) - measure.of(a) || tokensOf(b) - tokensOf(a));
  const agents = agentRows(view, ranked, measure).map(one);
  const advice = adviceOf(stats.rows).map(({ agentType, text }) =>
    one(Line(view.kit, fitPieces([{ text: `${view.g.warn} `, color: TONE_KEYS.warn }, { text: shortType(agentType) }, muted(` ${text}`)], view.width, view.g.ellipsis))),
  );
  // Spare rows set the agents apart first, then raise the chart.
  const used = 2 + agents.length + (advice.length === 0 ? 0 : advice.length + 1) + 1;
  const isAiry = used + agents.length - 1 + 2 + MIN_CHART_ROWS <= view.rows;
  const left = view.rows - used - (isAiry ? agents.length - 1 : 0) - 2;
  const list = isAiry ? agents.flatMap((unit, at) => (at === 0 ? [unit] : [blankUnit(view), unit])) : agents;
  const tokens = stats.turns.length > 1 && !view.isSpoken ? chart(view, stats, clamp(left, MIN_CHART_ROWS, CHART_ROWS)) : [];
  const note = stats.rows.some((row) => row.estimatedCostUsd > 0) ? [stats.rows.some((row) => row.unpriced > 0) ? "+ leaves out runs without a price" : "", "Claude Code's estimate"].filter((text) => text !== "") : [];
  return Page(view, { key: BODY, head: [headline(view, stats), ...blanks(view, view.rows > used ? 1 : 0)], units: spaced(view, [list, advice, tokens]), keys: [keys(note.toReversed())] });
};
