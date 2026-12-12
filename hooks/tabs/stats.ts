import type { RenderElement } from "claude-code";
import { RENAMES } from "../../src/core/agent-names.ts";
import { aggregate, heldShare, type MetricsRecord, METRICS_DIR, parseRecords } from "../../src/core/metrics.ts";
import { isSafeId } from "../../src/core/session-id.ts";
import { agentGlyph, COLUMN_GAP, displayWidth, fitEnd, formatDuration, formatTokens, formatUsd, padEnd, padStart, shortType } from "../../src/core/ui-kit.ts";
import { agentKey, fitPieces, type Level, levelMark, type Piece, spark, stack, type ThemeKey, TONE_KEYS } from "../../src/core/visual.ts";
import { type Host, reason, type State, update } from "../host.ts";
import type { Subcommand } from "../omca-router.ts";
import { keyButton, noticeRow, open, type TabView, type View } from "../pane.ts";
import { Card, isRemote, Line, Row, ROW_GAP } from "../ui.ts";

type Stats = State["stats"];
type StatsRow = Stats["rows"][number];

const GAP = "  ";
// Columns give way until the longest agent name has this many cells, or all of it.
const NAME_TARGET = 20;
const CARD_FRAME = 4;
// Below this many body rows the Agents card drops its frame, title and column header.
const FRAMED_ROWS = 8;
// The sparkline never needs more cells than the widest body.
const TURNS_KEPT = 200;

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

type Column = { header: string; width: number; cell: (row: StatsRow, view: View, most: number) => Piece[] };

const right = (text: string, width: number, color?: Piece["color"]): Piece[] => [
  { text: padStart(text, width), ...(color === undefined ? {} : { color }) },
];

function evidenceLevel(rate: number): Level {
  if (rate >= 1) return "ok";
  return rate <= 0 ? "fail" : "warn";
}

const BAR = 10;

// Read-only roles never run the checks that log evidence, so their evidence rate means nothing.
const EVIDENCE_ROLES: ReadonlySet<string> = new Set(["executor", "build-fixer"]);

// Drawn in ORDER; a narrow body keeps the columns earliest in KEEP_ORDER that leave the names their room.
const COLUMNS = {
  bar: {
    header: "",
    width: BAR,
    cell: (row, view, most) =>
      stack(
        [
          { value: row.count, color: agentKey(row.agentType), ascii: "#" },
          { value: most - row.count, color: TONE_KEYS.track, ascii: "." },
        ],
        BAR,
        view.isAscii,
      ),
  },
  runs: { header: "runs", width: 4, cell: (row) => right(String(row.count), 4) },
  median: {
    header: "median",
    width: 6,
    cell: (row, view) => (finished(row) === 0 ? right(view.g.dot, 6, TONE_KEYS.muted) : right(formatDuration(row.medianDurationMs), 6)),
  },
  tokens: { header: "tokens", width: 6, cell: (row) => right(formatTokens(row.inputTokens + row.outputTokens), 6) },
  cost: {
    header: "est. cost",
    width: 9,
    cell: (row, view) => {
      if (finished(row) === 0) return right(view.g.dot, 9, TONE_KEYS.muted);
      if (row.unpriced === finished(row)) return right("n/a", 9, TONE_KEYS.muted);
      return right(`${formatUsd(row.estimatedCostUsd)}${row.unpriced > 0 ? "+" : ""}`, 9);
    },
  },
  evidence: {
    header: "evidence",
    width: 8,
    cell: (row, view) => {
      if (finished(row) === 0) return right(view.g.dot, 8, TONE_KEYS.muted);
      if (!EVIDENCE_ROLES.has(shortType(row.agentType))) return right("n/a", 8, TONE_KEYS.muted);
      const { glyph, color } = levelMark(evidenceLevel(row.evidenceRate), view.g);
      const rate = ` ${Math.round(row.evidenceRate * 100)}%`;
      return [{ text: padStart(glyph, 8 - displayWidth(rate)), color }, { text: rate }];
    },
  },
  held: {
    header: "held",
    width: 4,
    cell: (row, view) => {
      const share = heldShare(row);
      if (share === null) return right("n/a", 4, TONE_KEYS.muted);
      return right(`${Math.round(share * 100)}%`, 4, levelMark(evidenceLevel(share), view.g).color);
    },
  },
} as const satisfies Record<string, Column>;

// Every outcome cell is a glyph, a space, the count padded to the widest count and a space after it.
function outcomesColumn(rows: readonly StatsRow[], g: View["g"]): Column {
  const digits = Math.max(1, ...rows.flatMap(({ outcomes }) => [outcomes.completed, outcomes.aborted, outcomes.empty].map((count) => String(count).length)));
  const marks = [g.check, g.cross, g.warn];
  const width = marks.reduce((sum, glyph) => sum + displayWidth(glyph) + 1 + digits + 1, 0);
  return {
    header: padEnd("outcomes", width),
    width,
    cell: (row) =>
      (
        [
          [g.check, row.outcomes.completed, TONE_KEYS.ok],
          [g.cross, row.outcomes.aborted, TONE_KEYS.fail],
          [g.warn, row.outcomes.empty, TONE_KEYS.warn],
        ] as const
      ).flatMap(([glyph, count, color]) => [
        { text: `${glyph} `, color: count === 0 ? TONE_KEYS.muted : color },
        { text: padEnd(String(count), digits + 1), ...(count === 0 ? { color: TONE_KEYS.muted } : {}) },
      ]),
  };
}

type Name = keyof typeof COLUMNS | "outcomes";
const ORDER: readonly Name[] = ["bar", "runs", "median", "tokens", "cost", "held", "evidence", "outcomes"];
const KEEP_ORDER: readonly Name[] = ["runs", "cost", "held", "evidence", "bar", "median", "tokens", "outcomes"];

// Walks KEEP_ORDER and keeps each column that still leaves the names their room, so a wide column
// that does not fit never hides a narrower one after it.
function layout(width: number, names: readonly string[], lead: number, all: Record<Name, Column>): { name: number; columns: Column[] } {
  const longest = Math.max(displayWidth("agent"), ...names.map(displayWidth));
  const need = Math.min(NAME_TARGET, longest);
  const kept = new Set<Name>();
  let room = width - lead;
  for (const name of KEEP_ORDER) {
    const cost = GAP.length + all[name].width;
    if (room - cost >= need) {
      kept.add(name);
      room -= cost;
    }
  }
  return { name: Math.max(1, Math.min(room, longest)), columns: ORDER.filter((name) => kept.has(name)).map((name) => all[name]) };
}

function summary(stats: Stats, g: View["g"], width: number): string {
  const total = stats.rows.reduce((sum, row) => sum + row.count, 0);
  const live = stats.rows.reduce((sum, row) => sum + row.outcomes.running, 0);
  const line = (skipped: string) =>
    [
      `${plural(total, "delegation")} in ${plural(stats.sessions, "session")}`,
      ...(live > 0 ? [`${live} running`] : []),
      ...(stats.skipped > 0 ? [skipped] : []),
    ].join(` ${g.dot} `);
  const full = line(`${plural(stats.skipped, "unreadable record")} skipped`);
  return fitEnd(displayWidth(full) <= width ? full : line(`${stats.skipped} skipped`), width, g.ellipsis);
}

function agentsCard(stats: Stats, view: View, width: number, isFramed: boolean): RenderElement {
  const inner = isFramed ? width - CARD_FRAME : width;
  const lead = displayWidth(`${view.g.agent} `);
  const { name, columns } = layout(inner, stats.rows.map((row) => shortType(row.agentType)), lead, { ...COLUMNS, outcomes: outcomesColumn(stats.rows, view.g) });
  const most = Math.max(1, ...stats.rows.map((row) => row.count));
  const cells = (pieces: readonly Piece[][]) => pieces.flatMap((piece) => [{ text: GAP }, ...piece]);
  const head = `${" ".repeat(lead)}${padEnd("agent", name)}${columns.map((column) => `${GAP}${padStart(column.header, column.width)}`).join("")}`;
  const meterMarks = view.isAscii ? marksOf(sharesOf(stats.rows), view) : new Map<string, string>();
  const lines = stats.rows.map((row) => {
    const color = agentKey(row.agentType);
    return Row(view.kit, {
      key: `stats-${row.agentType}`,
      pieces: [
        { text: `${meterMarks.get(row.agentType) ?? agentGlyph(row.agentType, view.g)} `, color },
        { text: padEnd(fitEnd(shortType(row.agentType), name, view.g.ellipsis), name) },
        ...cells(columns.map((column) => column.cell(row, view, most))),
      ],
    });
  });
  if (!isFramed) return view.kit.Box({ key: "stats-agents", flexDirection: "column", children: lines });
  return Card(view.kit, {
    key: "stats-agents",
    title: fitEnd(`Agents ${view.g.dot} ${plural(stats.rows.length, "type")}`, inner, view.g.ellipsis),
    tone: "info",
    isAscii: view.isAscii,
    width,
    children: [view.kit.Text({ dimColor: true, children: [head] }), ...lines],
  });
}

function tokensCard(stats: Stats, view: View, width: number): RenderElement | undefined {
  if (stats.turns.length === 0) return undefined;
  const inner = width - CARD_FRAME;
  const peak = Math.max(...stats.turns.map((turn) => turn.tokens));
  const note = ` peak ${formatTokens(peak)}`;
  const shown = stats.turns.slice(-Math.max(1, inner - displayWidth(note)));
  const strip = [...spark(shown.map((turn) => turn.tokens), view.isAscii)].map((cell, index) => ({
    text: cell,
    color: agentKey(shown[index]?.agentType ?? ""),
  }));
  const isCut = shown.length < stats.turns.length;
  return Card(view.kit, {
    key: "stats-tokens",
    title: fitEnd(`Tokens per delegation ${view.g.dot} ${isCut ? `last ${shown.length} of ` : ""}${plural(stats.turns.length, "delegation")}`, inner, view.g.ellipsis),
    tone: "info",
    isAscii: view.isAscii,
    width,
    children: [Line(view.kit, fitPieces([...strip, { text: note, color: TONE_KEYS.muted }], inner, view.g.ellipsis))],
  });
}

function costNotes(stats: Stats, g: View["g"]): string {
  const partial = stats.rows.filter((row) => row.unpriced > 0 && row.unpriced < finished(row));
  const excluded = partial.reduce((sum, row) => sum + row.unpriced, 0);
  return [
    ...(excluded > 0 ? [`+ excludes ${plural(excluded, "unpriced run")}`] : []),
    ...(stats.rows.some((row) => row.unpriced > 0 && row.unpriced === finished(row)) ? ["n/a: no cost from Claude Code"] : []),
    "Claude Code's estimate",
  ].join(` ${g.dot} `);
}

// Without color, the ASCII meter tells the costliest agents apart by these marks.
// Every agent after them shares the "other" mark.
const METER_MARKS = ["#", "=", "+", "*", "%", "&", "~"] as const;
const OTHER_MARK = "o";

type Part = { mark: string; color: ThemeKey; usd: number };

function sharesOf(rows: readonly StatsRow[]): StatsRow[] {
  return rows
    .filter((row) => finished(row) > row.unpriced && row.estimatedCostUsd > 0)
    .toSorted((a, b) => b.estimatedCostUsd - a.estimatedCostUsd);
}

function marksOf(shares: readonly StatsRow[], view: View): Map<string, string> {
  return new Map(
    shares.map((row, index) => [row.agentType, view.isAscii ? (METER_MARKS[index] ?? OTHER_MARK) : agentGlyph(row.agentType, view.g)]),
  );
}

function partsOf(shares: readonly StatsRow[], view: View): Part[] {
  const marks = marksOf(shares, view);
  const own = view.isAscii ? shares.slice(0, METER_MARKS.length) : shares;
  const rest = shares.slice(own.length);
  const parts = own.map((row) => ({
    mark: marks.get(row.agentType) ?? OTHER_MARK,
    color: agentKey(row.agentType),
    usd: row.estimatedCostUsd,
  }));
  if (rest.length === 0) return parts;
  return [...parts, { mark: OTHER_MARK, color: TONE_KEYS.muted, usd: rest.reduce((sum, row) => sum + row.estimatedCostUsd, 0) }];
}

function costCard(stats: Stats, view: View, width: number): RenderElement {
  const { Text } = view.kit;
  const inner = width - CARD_FRAME;
  const priced = stats.rows.filter((row) => finished(row) > row.unpriced);
  const title = fitEnd("Estimated cost", inner, view.g.ellipsis);
  if (priced.length === 0) {
    return Card(view.kit, {
      key: "stats-cost",
      title,
      tone: "warn",
      isAscii: view.isAscii,
      width,
      children: [Text({ dimColor: true, wrap: "wrap", children: ["No finished run has a cost from Claude Code, so no cost is shown"] })],
    });
  }
  const total = priced.reduce((sum, row) => sum + row.estimatedCostUsd, 0);
  const money = `${formatUsd(total)}${stats.rows.some((row) => row.unpriced > 0) ? "+" : ""}`;
  const parts = partsOf(sharesOf(stats.rows), view);
  const meter = stack(
    parts.length === 0
      ? [{ value: 1, color: TONE_KEYS.track, ascii: "." }]
      : parts.map((part) => ({ value: part.usd, color: part.color, ascii: part.mark })),
    Math.max(0, inner - displayWidth(money) - 1),
    view.isAscii,
  );
  const notes = costNotes(stats, view.g);
  return Card(view.kit, {
    key: "stats-cost",
    title,
    tone: "ok",
    isAscii: view.isAscii,
    width,
    children: [
      Line(view.kit, fitPieces([{ text: money, bold: true }, { text: " " }, ...meter], inner, view.g.ellipsis)),
      Text({ dimColor: true, wrap: "wrap", children: [notes] }),
    ],
  });
}

function sideBySide(view: View, key: string, cards: readonly RenderElement[]): RenderElement {
  return view.kit.Box({ key, flexDirection: "row", columnGap: COLUMN_GAP, width: view.width, children: cards });
}

export const view: TabView = async (host, view) => {
  const stats = (await host.state.stats.get()).value;
  const words = { loading: "Reading the delegation records", empty: "No delegation statistics have been collected yet." };
  const reload = () => keyButton(view, "r", "Reload", () => load(host));
  if (stats === undefined) return [noticeRow(view, { kind: "loading" }, words)];
  if (stats.error !== null) return [noticeRow(view, { kind: "error", reason: stats.error }, words), reload()];
  const { Text } = view.kit;
  if (stats.rows.length === 0) {
    return [
      noticeRow(view, { kind: "empty" }, words),
      ...(stats.skipped > 0 ? [Text({ dimColor: true, children: [`${plural(stats.skipped, "unreadable record")} skipped`] })] : []),
      reload(),
    ];
  }
  const isFramed = view.rows >= FRAMED_ROWS;
  const half = Math.floor((view.width - COLUMN_GAP) / 2);
  const tokens = tokensCard(stats, view, view.tier === "split" ? half : view.width);
  const isPair = view.tier === "split" && tokens !== undefined;
  const cost = costCard(stats, view, isPair ? view.width - COLUMN_GAP - half : view.width);
  const lower = isPair ? [sideBySide(view, "stats-lower", [tokens, cost])] : [...(tokens === undefined ? [] : [tokens]), cost];
  const cards = [agentsCard(stats, view, view.width, isFramed), ...lower];
  return [
    Text({ dimColor: true, children: [summary(stats, view.g, view.width)] }),
    ...(isRemote(view.kit) ? [view.kit.Box({ key: "stats-cards", flexDirection: "column", rowGap: ROW_GAP, children: cards })] : cards),
    reload(),
  ];
};
