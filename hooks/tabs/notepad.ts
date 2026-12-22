import type { RenderElement } from "claude-code";
import { isPlanName, matches, NOTEPAD_SECTIONS, type NotepadSection, parseEntries } from "../../src/core/notepad.ts";
import { clean } from "../../src/core/text.ts";
import { displayWidth, fitEnd, formatWhen, padEnd, sinceText } from "../../src/core/ui-kit.ts";
import { fitPieces, type Piece, piecesWidth, redact, themeKey, type Tone, TONE_KEYS } from "../../src/core/visual.ts";
import type { Input } from "../dispatch.ts";
import { type Host, reason, type State } from "../host.ts";
import { blanks, noticeRow, patchPane, refocus, refocusRemote, type TabView, type View } from "../pane.ts";
import { aimKeys, markdownUnits, resetOffset, ScrollRegion, type Unit } from "../regions.ts";
import { type Key, Keys, label, muted, Page, pressRow, rowCells, Section, sides, spaced, spaces } from "../rows.ts";
import { Field, isRemote, Line } from "../ui.ts";
import { Empty } from "./empty.ts";

type Notepad = NonNullable<State["pane"]["notepad"]>;

const NOTEPADS = ".omca/notepads";
const FIND = "notepad-find";
const PICK = "notepad-plan-";
const PAGE = "notepad-page";
const PREVIEW = "notepad-preview";
const PICKER = "notepad-picker";
const NAME_CELLS = 9;
// A tab this tall keeps a blank row under its title.
const ROOMY_ROWS = 14;
// A blank row, the section's heading and two of its rows.
const MIN_PREVIEW_ROWS = 4;
const rowKey = (name: NotepadSection) => `notepad-section-${name}`;
const TONES: Readonly<Record<NotepadSection, Tone>> = { learnings: "info", issues: "warn", decisions: "active", problems: "fail" };

type Ranked = { name: string; at: number };

let signature: string | undefined;
let ranking: { root: string; stamp: number; plans: Ranked[] } | undefined;
let chosen: string | undefined;
let query = "";
let isSearching = false;
let isPicking = false;
let opened: NotepadSection | undefined;
let current: NotepadSection | undefined;
// The sections the latest terminal drawing listed with a note in them; none on a page or in the picker.
let laid: readonly NotepadSection[] = [];

export const reset = (): void => {
  resetOffset(PAGE);
  signature = undefined;
  ranking = undefined;
  chosen = undefined;
  query = "";
  isSearching = false;
  isPicking = false;
  opened = undefined;
  current = undefined;
};

// Every notepad, the most recently written first. A listing reports a directory's time as 0, so a
// notepad is as recent as its newest section file; one that cannot be listed counts as oldest. The
// server bumps `.omca/notepads` on every write, so the ranking is listed again only when that moves.
async function rankedNotepads(host: Host, root: string): Promise<Ranked[]> {
  const dir = `${root}/${NOTEPADS}`;
  const stamp = await host.fs.stat(dir).then(
    ({ mtimeMs }) => mtimeMs,
    () => undefined,
  );
  if (stamp !== undefined && ranking?.root === root && ranking.stamp === stamp) return ranking.plans;
  const found = (await host.fs.exists(dir)) ? (await host.fs.list(dir)).filter((entry) => entry.kind === "dir" && isPlanName(entry.name)) : [];
  const written = await Promise.all(
    found.map(async ({ name }) => {
      const files = await host.fs.list(`${dir}/${name}`).catch(() => []);
      return { name, at: Math.max(0, ...files.filter((file) => file.kind === "file").map((file) => file.mtimeMs)) };
    }),
  );
  const plans = written.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
  ranking = stamp === undefined ? undefined : { root, stamp, plans };
  return plans;
}

// Unchanged files answer undefined, so a refresh writes, and redraws, nothing.
export async function read(
  host: Host,
  root: string,
): Promise<{ notepad: Notepad | null; error: string | null } | undefined> {
  try {
    const plans = await rankedNotepads(host, root);
    const shown = plans.find((plan) => plan.name === chosen) ?? plans[0];
    if (shown === undefined) {
      if (signature === "none") return undefined;
      signature = "none";
      return { notepad: null, error: null };
    }
    const dir = `${root}/${NOTEPADS}/${shown.name}`;
    const files = (await host.fs.exists(dir)) ? await host.fs.list(dir) : [];
    const present = NOTEPAD_SECTIONS.flatMap((name) => {
      const file = files.find((entry) => entry.kind === "file" && entry.name === `${name}.md`);
      return file === undefined ? [] : [{ name, path: `${dir}/${file.name}`, seen: `${file.mtimeMs}:${file.size}` }];
    });
    const seen = [
      shown.name,
      ...plans.map((plan) => `${plan.name}:${plan.at}`),
      ...present.map((section) => `${section.name}:${section.seen}`),
    ].join("|");
    if (seen === signature) return undefined;
    const sections = await Promise.all(
      present.map(async (section) => ({ name: section.name, text: clean(await host.fs.read(section.path)).trim() })),
    );
    signature = seen;
    return {
      notepad: {
        planName: shown.name,
        plans: plans.map((plan) => plan.name),
        sections: sections.filter((section) => section.text !== ""),
      },
      error: null,
    };
  } catch (error) {
    const failure = `Could not read the notepad: ${reason(error)}`;
    if (signature === failure) return undefined;
    signature = failure;
    return { notepad: null, error: failure };
  }
}

async function choose(host: Host, name: string): Promise<void> {
  chosen = name;
  opened = undefined;
  isPicking = false;
  signature = undefined;
  const pad = await read(host, await host.session.root());
  if (pad !== undefined) {
    await patchPane(host, (pane) => ({ ...pane, notepad: pad.notepad, errors: { ...pane.errors, notepad: pad.error } }));
  }
  current = undefined;
  host.ui.invalidate();
  refocus(host, rowKey(pad?.notepad?.sections[0]?.name ?? "learnings"), "notepad");
}

const heading = (name: NotepadSection) => `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

type Shown = { name: NotepadSection; total: number; masked: number; entries: { at: number | null; text: string }[] };

function shownSections(notepad: Notepad, view: View): Shown[] {
  return NOTEPAD_SECTIONS.map((name) => {
    let masked = 0;
    const entries = parseEntries(notepad.sections.find((section) => section.name === name)?.text ?? "").map((entry) => {
      const cleaned = redact(entry.text, view.home, view.g.mask);
      masked += cleaned.masked;
      return { at: entry.at, text: cleaned.text };
    });
    return { name, total: entries.length, masked, entries: entries.filter((entry) => matches(entry, query)) };
  });
}

const sum = (sections: readonly Shown[], of: (section: Shown) => number) => sections.reduce((total, section) => total + of(section), 0);

// Each entry under the time it was written, a blank row between two.
function sectionUnits(view: View, section: Shown, key: string): Unit[] {
  const { kit, g, width } = view;
  const line = (text: string): Unit => ({ element: Line(kit, [muted(fitEnd(text, width, g.ellipsis))]), rows: 1 });
  if (section.entries.length === 0) return [line(`No note matches "${query.trim()}"`)];
  return spaced(
    view,
    section.entries.map((entry, index) => [line(entry.at === null ? "undated" : formatWhen(entry.at)), ...markdownUnits(kit, entry.text, width, `${key}-${section.name}-${index}`)]),
  );
}

const planPiece = (notepad: Notepad): Piece => ({ text: notepad.planName, color: TONE_KEYS.plan, bold: true });

// Whole pieces go as the room shrinks: the masked count, then "entries" before "match".
function headerPieces(view: View, lead: readonly Piece[], entries: number, found: number, masked: number): Piece[] {
  const total = plural(entries, "note", "notes");
  const isFinding = query.trim() !== "";
  const pieces = (count: string, isMaskedShown: boolean): Piece[] => [
    ...lead,
    { text: ` ${view.g.dot} ${count}`, color: TONE_KEYS.muted },
    ...(isMaskedShown && masked > 0 ? [{ text: ` ${view.g.dot} ${masked} masked`, color: TONE_KEYS.warn }] : []),
  ];
  const long = isFinding ? `${found} of ${total} match` : total;
  const shortest = pieces(isFinding ? `${found} of ${entries} match` : total, false);
  const fitting = [pieces(long, true), pieces(long, false), shortest].find((one) => piecesWidth(one) <= view.width);
  return fitting ?? fitPieces(shortest, view.width, view.g.ellipsis);
}

// Clear shows with the field, not with a query, so typing never shifts the ring, which the engine holds by position.
function findKeys(host: Host, view: View): Key[] {
  const find = () => {
    isSearching = true;
    host.ui.invalidate();
    refocus(host, FIND, "notepad");
  };
  const clear = () => {
    resetOffset(PAGE);
    query = "";
    isSearching = false;
    host.ui.invalidate();
    refocusRemote(host, view, "f", "notepad");
  };
  return [{ hotkey: "f", label: "Find", work: find }, ...(isSearching || query !== "" ? [{ hotkey: "w", label: "Clear", work: clear }] : [])];
}

function pickKeys(host: Host, notepad: Notepad): Key[] {
  const pick = () => {
    isPicking = true;
    host.ui.invalidate();
    refocus(host, `${PICK}${notepad.planName}`, "notepad");
  };
  return notepad.plans.length > 1 ? [{ hotkey: "l", label: `Plans (${notepad.plans.length})`, short: "Plans", work: pick }] : [];
}

function field(host: Host, view: View): RenderElement {
  const search = (value: string) => {
    resetOffset(PAGE);
    query = value;
    host.ui.invalidate();
  };
  return Field(view.kit, {
    key: FIND,
    label: "Find",
    placeholder: fitEnd("find in the notes", Math.max(1, view.width - 2), view.g.ellipsis),
    value: query,
    onInput: search,
    onSubmit: (value) => {
      search(value);
      isSearching = false;
    },
  });
}

// The engine empties a submitted field, so a query that outlives its Enter shows as a line.
const held = (view: View): RenderElement =>
  view.kit.Text({ wrap: "truncate-end", children: [fitEnd(`Find: ${query}`, view.width, view.g.ellipsis)] });

const finder = (host: Host, view: View): RenderElement[] => (isSearching ? [field(host, view)] : query === "" ? [] : [held(view)]);

function picker(host: Host, notepad: Notepad, view: View): RenderElement[] {
  const { g, width } = view;
  const back: Key = {
    hotkey: "l",
    label: "Back",
    work: () => {
      isPicking = false;
      host.ui.invalidate();
      refocus(host, "l", "notepad");
    },
  };
  const units = notepad.plans.map((name): Unit => {
    const isShown = name === notepad.planName;
    const text = fitEnd(name, rowCells(view), g.ellipsis);
    return { element: pressRow(view, { key: `${PICK}${name}`, label: name, body: [{ text }, spaces(rowCells(view) - displayWidth(text))], isCurrent: isShown, onPress: () => choose(host, name) }), rows: 1 };
  });
  return Page(view, { key: PICKER, head: [Line(view.kit, [label(fitEnd("Notes by plan", width, g.ellipsis))]), ...blanks(view, view.rows > units.length + 2 ? 1 : 0)], units, keys: [Keys(view, "notepad-keys", [back], ["newest first"])] });
}

function openPage(host: Host, name: NotepadSection): void {
  opened = name;
  resetOffset(PAGE);
  host.ui.invalidate();
  refocus(host, "b", "notepad");
}

function closePage(host: Host, name: NotepadSection): void {
  opened = undefined;
  host.ui.invalidate();
  refocus(host, rowKey(name), "notepad");
}

// The section whose row holds the focus, or the first with a note; the preview shows it.
const currentOf = (sections: readonly Shown[]): Shown | undefined => sections.find((section) => section.name === current && section.entries.length > 0) ?? sections.find((section) => section.entries.length > 0);

function sectionRow(host: Host, view: View, section: Shown, isCurrent: boolean): RenderElement {
  const { kit, g } = view;
  const width = rowCells(view);
  const name = heading(section.name);
  if (section.entries.length === 0) return Line(kit, fitPieces([muted(`${g.pending} ${padEnd(name, NAME_CELLS)}  ${section.total === 0 ? "nothing yet" : "no match"}`)], width, g.ellipsis));
  const count = query.trim() === "" ? plural(section.total, "note", "notes") : `${section.entries.length} of ${section.total} match`;
  const newest = Math.max(...section.entries.flatMap((entry) => (entry.at === null ? [] : [entry.at])));
  const left: Piece[] = [{ text: `${g.running} `, color: themeKey(TONES[section.name]) }, { text: padEnd(name, NAME_CELLS) }, muted(`  ${count}`)];
  const right = Number.isFinite(newest) ? [muted(sinceText(view.now - newest))] : [];
  return pressRow(view, { key: rowKey(section.name), label: `${name}: ${count}`, body: sides(left, right, width, g.ellipsis), isCurrent, onPress: () => openPage(host, section.name) });
}

function page(host: Host, notepad: Notepad, view: View, section: Shown): RenderElement[] {
  const { kit, g } = view;
  const lead: Piece[] = [
    planPiece(notepad),
    { text: ` ${g.dot} `, color: TONE_KEYS.muted },
    { text: heading(section.name), color: themeKey(TONES[section.name]), bold: true },
  ];
  const head = [Line(kit, headerPieces(view, lead, section.total, section.entries.length, section.masked)), ...finder(host, view)];
  const keys = Keys(view, "notepad-keys", [{ hotkey: "b", label: "Back", work: () => closePage(host, section.name) }, ...findKeys(host, view)]);
  return Page(view, { key: PAGE, head: [...head, ...blanks(view, view.rows >= ROOMY_ROWS ? 1 : 0)], units: sectionUnits(view, section, "note"), keys: [keys] });
}

/** Steps the focus through the sections, since a preview that overflows brings the arrows here; false on a page, which they scroll. */
export function scroll(host: Host, e: Input<"ui.scroll">): boolean {
  if (laid.length === 0) return false;
  const at = Math.max(0, current === undefined ? 0 : laid.indexOf(current));
  const isStep = Math.abs(e.by) < e.bodyRows;
  const to = laid[Math.min(laid.length - 1, Math.max(0, at + Math.sign(e.by) * (isStep ? 1 : laid.length)))];
  if (to === undefined) return false;
  if (to !== current) resetOffset(PREVIEW);
  current = to;
  host.ui.invalidate();
  refocus(host, rowKey(to), "notepad");
  return true;
}

/** Aims the scroll keys at the open page, and notes the section whose row takes the ring. */
export function focus(host: Host, e: Input<"ui.focus">): void {
  aimKeys(opened === undefined ? undefined : PAGE);
  const name = NOTEPAD_SECTIONS.find((section) => rowKey(section) === e.element);
  if (name === undefined || name === current) return;
  current = name;
  resetOffset(PREVIEW);
  host.ui.invalidate();
}

export const view: TabView = async (host, view) => {
  if (!isRemote(view.kit)) laid = [];
  const pane = (await host.state.pane.get()).value;
  const words = { loading: "Reading the notes", empty: "" };
  if (pane === undefined) return [noticeRow(view, { kind: "loading" }, words)];
  if (pane.errors.notepad !== null) return [noticeRow(view, { kind: "error", reason: pane.errors.notepad }, words)];
  const { notepad } = pane;
  if (notepad === null) return Empty(host, view, "No notes yet", "While a plan runs, agents write down what they learn, decide and get stuck on. Their notes show here, and the next agent reads them.");
  if (isPicking && notepad.plans.length > 1) return picker(host, notepad, view);
  const sections = shownSections(notepad, view);
  const open = sections.find((section) => section.name === opened);
  if (open !== undefined && open.total > 0) return page(host, notepad, view, open);
  opened = undefined;
  if (!isRemote(view.kit)) laid = sections.flatMap((section) => (section.entries.length > 0 ? [section.name] : []));
  const { kit, g, width } = view;
  const entries = sum(sections, (section) => section.total);
  const found = sum(sections, (section) => section.entries.length);
  const keys = Keys(view, "notepad-keys", [...(entries === 0 ? [] : findKeys(host, view)), ...pickKeys(host, notepad)]);
  const head = [Line(kit, headerPieces(view, [planPiece(notepad)], entries, found, sum(sections, (section) => section.masked))), ...finder(host, view)];
  if (entries === 0) return Page(view, { key: PAGE, head, units: [{ element: Line(kit, [muted(fitEnd("Nothing is written down for this plan yet.", width, g.ellipsis))]), rows: 1 }], keys: [keys] });
  const shown = currentOf(sections);
  const rows = sections.map((section) => sectionRow(host, view, section, section === shown));
  const top = [...head, ...blanks(view, view.rows >= ROOMY_ROWS ? 1 : 0), ...rows];
  const room = view.rows - top.length - 1;
  if (isRemote(kit) || shown === undefined || room < MIN_PREVIEW_ROWS) return [...top, ...(isRemote(kit) ? [] : blanks(view, room)), keys];
  const units = sectionUnits(view, shown, "peek");
  const height = Math.min(room - 2, rowsOf(units));
  const body = ScrollRegion({ kit, g, key: PREVIEW, left: 0, top: top.length + 2, width, height, units, layout: view.layout });
  return [...top, ...blanks(view, 1), Section(view, heading(shown.name), plural(shown.entries.length, "note", "notes")), body, ...blanks(view, room - 2 - height), keys];
};

const rowsOf = (units: readonly Unit[]): number => units.reduce((rows, unit) => rows + unit.rows, 0);
