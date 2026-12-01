import type { AgentInfo, On, SessionMessage, RenderElement, RenderSurface, SettingsSource, StateRead, TurnUsage, UiPane, UiSelection } from "claude-code";
import { mock, type MockClock } from "claude-code/testing";
import { joinPath, normalizePath, type Platform } from "../../src/core/path.ts";
import { displayWidth, formatWhen } from "../../src/core/ui-kit.ts";

export const PLUGIN = "oh-my-claudeagent";
export const ROOT = "/work";
const HOME = "/home/u";
export const SESSION = "s1";
export const LEDGER = `${ROOT}/.omca/evidence/verification-evidence.json`;
const OUTPUT_STYLE = "---\nname: OMCA Default\nkeep-coding-instructions: true\nforce-for-plugin: true\n---\n\n# oh-my-claudeagent\n";

// Where the session runs: the platform's path shape and the environment that names its home.
// `root` and `home` are spelled as the engine reports them; the other paths are normalized, the way the mod writes them.
export type Layout = {
  name: string;
  platform: Platform;
  root: string;
  home: string;
  env: Readonly<Record<string, string>>;
  settings: string;
};

function layoutOf(name: string, platform: Platform, root: string, home: string, env: Record<string, string>): Layout {
  return {
    name,
    platform,
    root,
    home,
    env,
    settings: joinPath(platform, home, ".claude", "settings.json"),
  };
}

export const POSIX = layoutOf("posix", "linux", ROOT, HOME, { HOME });
export const WINDOWS = layoutOf("win32", "win32", "C:\\work", "C:\\Users\\u", { USERPROFILE: "C:\\Users\\u" });
export const LAYOUTS: readonly Layout[] = [POSIX, WINDOWS];

// A test names the fields the mod reads; `agent.list` fills the rest.
type ListedAgent = Pick<AgentInfo, "id" | "description" | "type" | "status" | "parentId"> & Partial<Pick<AgentInfo, "cost">>;

const listed = (agent: ListedAgent): AgentInfo => ({
  kind: "local_agent",
  taskStatus: "running",
  label: agent.description,
  startTime: 0,
  cwd: ROOT,
  tokenCount: 0,
  tokenSamples: [],
  hasRow: false,
  ...agent,
});

export type World = {
  tools: string[];
  layout: Layout;
  sessionId: string;
  spelled: (path: string) => string;
  files: Map<string, { text: string; mtimeMs: number }>;
  /** A directory's own mtime for `fs.stat`, set by `touchDir`; a directory left out reports 0. */
  dirs: Map<string, number>;
  /** Paths whose `fs.exists` is refused, as a permission rule refuses it. */
  refused: Set<string>;
  /** Paths whose `fs.stat` reports `isLink`, set by `linkAt`. */
  links: Set<string>;
  /** Paths whose `fs.stat` carries no `version`, set by `withoutVersion`. */
  unversioned: Set<string>;
  /** Called with the path as given and the text of each file `fs.rename` moves into place. */
  onMove: ((to: string, text: string) => void) | undefined;
  /** Set to make `fs.rename` or `fs.remove` refuse with this reason, as an untrusted folder does. */
  moveDeny: string | undefined;
  removeDeny: string | undefined;
  settings: Record<string, unknown>;
  /** One source's settings, answered for `settings.read({ source })`; a source left out answers `settings`. */
  sources: Partial<Record<SettingsSource, Record<string, unknown>>>;
  agents: ListedAgent[];
  panes: UiPane[];
  reads: string[];
  /** The paths `fs.read` was asked for; `reads` also holds exists, stat and list calls. */
  contentReads: string[];
  /** The paths `fs.list` was asked for. */
  lists: string[];
  holds: Map<string, Promise<void>>;
  focused: string[];
  selection: UiSelection | undefined;
  selectionReads: number;
  surfaces: RenderSurface[];
  invalidations: number;
  toasts: string[];
  toastOptions: { timeoutMs?: number | undefined; place?: string | undefined; key?: string | undefined; priority?: string | undefined }[];
  /** Why `ui.blit` refuses, as the engine says it for an Image that draws its alt, for every source or by source; undefined takes every blit. */
  blitDeny: string | ((source: unknown) => string | undefined) | undefined;
  /** The stable code a refused blit carries beside its `deny`, as `tmux-passthrough` for tmux holding pictures back. */
  blitFix: "tmux-passthrough" | undefined;
  blits: { requestId: string; key: string; cells: string | undefined; columns: number | undefined; rows: number | undefined }[];
  /** What `$.ui.status` was called with, in order; undefined clears the line. */
  statuses: (string | undefined)[];
  conversations: Map<string, SessionMessage[]>;
  opened: unknown[];
  /** Why `ui.open` leaves a pane unplaced; undefined places every pane. */
  unplaced: string | undefined;
  logs: string[];
  said: string[];
  clock: MockClock;
  style: string | undefined;
  /** The engine version `session.version` answers; undefined refuses the call. */
  version: string | undefined;
};

const parent = (path: string) => path.slice(0, path.lastIndexOf("/"));

// The test engine resolves a path that is not absolute on its host against its own directory
// before a handler sees it. On a POSIX host a drive or backslash UNC path arrives as `<cwd>/C:\x`;
// a real Windows engine passes it as written, which is the spelling this restores.
const WINDOWS_SPELLING = /^\/.*?\/(?=[A-Za-z]:[\\/]|\\\\)/;
const DRIVE = /^[A-Za-z]:(?=[\\/])/;

/**
 * A Windows host resolves a POSIX-absolute path such as `/work/x` to `D:\work\x` and writes the
 * separators of a drive path as backslashes, where the mod wrote `/work/x` and `C:/work/x`. This
 * restores the mod's spelling so a handler sees the same string on every host.
 */
export function hostSpelling(path: string, platform: Platform): string {
  if (!DRIVE.test(path)) return path;
  return (platform === "win32" ? path : path.replace(DRIVE, "")).replace(/\\/g, "/");
}

// The engine's file, session, settings, pane and clock calls answered from memory. A file is
// found under any spelling of its path: separators and `.` or `..` parts are resolved the way
// the platform's file system would.
export function world(
  on: On,
  files: Readonly<Record<string, string>> = {},
  settings: Record<string, unknown> = {},
  env: Readonly<Record<string, string>> = {},
  layout: Layout = POSIX,
): World {
  const spelled = (path: string) => hostSpelling(layout.platform === "win32" ? path.replace(WINDOWS_SPELLING, "") : path, layout.platform);
  const key = (path: string) => normalizePath(layout.platform, spelled(path));
  const w: World = {
    layout,
    sessionId: SESSION,
    spelled,
    files: new Map(Object.entries(files).map(([path, text], index) => [key(path), { text, mtimeMs: 1_000 + index }])),
    dirs: new Map(),
    refused: new Set(),
    links: new Set(),
    unversioned: new Set(),
    onMove: undefined,
    moveDeny: undefined,
    removeDeny: undefined,
    settings,
    sources: {},
    agents: [],
    panes: [],
    reads: [],
    contentReads: [],
    lists: [],
    holds: new Map(),
    focused: [],
    selection: undefined,
    selectionReads: 0,
    surfaces: ["terminal"],
    tools: ["Bash", "TaskCreate", "TaskUpdate"],
    invalidations: 0,
    toasts: [],
    toastOptions: [],
    blitDeny: undefined,
    blitFix: undefined,
    blits: [],
    statuses: [],
    conversations: new Map(),
    opened: [],
    unplaced: undefined,
    logs: [],
    said: [],
    clock: mock.clock(on, { now: Date.UTC(2026, 9, 2, 12, 0, 0) }),
    style: OUTPUT_STYLE,
    version: "2.1.332",
  };
  mock.env(on, { OMCA_GLYPHS: "unicode", ...layout.env, ...env });
  on("session.root", () => ({ value: layout.root }));
  on("process.run", { argv: ["git", "rev-parse", "--show-toplevel"] }, () => ({
    value: { exitCode: 0, stdout: `${layout.root.replaceAll("\\", "/")}\n`, stderr: "", isStdoutTruncated: false, isStderrTruncated: false },
  }));
  on("session.id", () => ({ value: w.sessionId }));
  on("settings.read", (_$, e) => ({ value: (e.source === undefined ? undefined : w.sources[e.source]) ?? w.settings }));
  on("agent.list", () => ({ value: w.agents.map(listed) }));
  on("tool.list", () => ({ value: w.tools.map((name) => ({ name })) as never }));
  on("fs.read", { path: /[\\/]output-styles[\\/]omca-default\.md$/ }, (_$, e) => {
    w.reads.push(spelled(e.path));
    w.contentReads.push(spelled(e.path));
    return w.style === undefined ? { deny: `ENOENT: no such file, ${spelled(e.path)}` } : { value: w.style };
  });
  on("fs.read", async (_$, e) => {
    w.reads.push(spelled(e.path));
    w.contentReads.push(spelled(e.path));
    await w.holds.get(key(e.path));
    const file = w.files.get(key(e.path));
    if (file === undefined) return { deny: `ENOENT: no such file, ${spelled(e.path)}` };
    return { value: file.text };
  });
  on("fs.exists", (_$, e) => {
    w.reads.push(spelled(e.path));
    if (w.refused.has(key(e.path))) return { deny: `refused: ${spelled(e.path)}` };
    return { value: w.files.has(key(e.path)) || [...w.files.keys()].some((path) => path.startsWith(`${key(e.path)}/`)) };
  });
  on("fs.stat", (_$, e) => {
    w.reads.push(spelled(e.path));
    const file = w.files.get(key(e.path));
    if (file === undefined) {
      const isDir = w.dirs.has(key(e.path)) || [...w.files.keys()].some((path) => path.startsWith(`${key(e.path)}/`));
      if (isDir) return { value: { kind: "dir", size: 0, mtimeMs: w.dirs.get(key(e.path)) ?? 0, isLink: false } };
      return { deny: `ENOENT: no such file, ${spelled(e.path)}` };
    }
    const stat = { kind: "file" as const, size: file.text.length, mtimeMs: file.mtimeMs, isLink: w.links.has(key(e.path)) };
    return { value: w.unversioned.has(key(e.path)) ? stat : { ...stat, version: file.mtimeMs } };
  });
  on("fs.rename", (_$, e) => {
    const file = w.files.get(key(e.from));
    if (w.moveDeny !== undefined) return { deny: w.moveDeny };
    if (file === undefined) return { deny: `ENOENT: no such file, ${spelled(e.from)}` };
    w.onMove?.(e.to, file.text);
    w.files.delete(key(e.from));
    w.files.set(key(e.to), file);
    return { value: undefined };
  });
  on("fs.remove", (_$, e) => {
    if (w.removeDeny !== undefined) return { deny: w.removeDeny };
    if (!w.files.delete(key(e.path))) return { deny: `ENOENT: no such file, ${spelled(e.path)}` };
    return { value: undefined };
  });
  on("fs.list", (_$, e) => {
    w.reads.push(spelled(e.path));
    w.lists.push(spelled(e.path));
    const dir = key(e.path);
    const files = [...w.files.entries()]
      .filter(([path]) => parent(path) === dir)
      .map(([path, file]) => ({
        name: path.slice(dir.length + 1),
        kind: "file" as const,
        size: file.text.length,
        mtimeMs: file.mtimeMs,
        isLink: false,
      }));
    const dirs = new Set(
      [...w.files.keys()]
        .filter((path) => path.startsWith(`${dir}/`) && parent(path) !== dir)
        .map((path) => path.slice(dir.length + 1).split("/")[0] ?? ""),
    );
    const entries = [...files, ...[...dirs].map((name) => ({ name, kind: "dir" as const, size: 0, mtimeMs: 0, isLink: false }))];
    return entries.length === 0 ? { deny: `ENOENT: no such directory, ${spelled(e.path)}` } : { value: entries };
  });
  on("ui.open", (_$, e) => (w.opened.push(e), { value: w.unplaced === undefined ? { isPlaced: true } : { isPlaced: false, reason: w.unplaced } }));
  on("ui.close", () => ({ value: undefined }));
  on("ui.log", (_$, e) => (w.logs.push(e.text), e.to === "debug" || w.said.push(e.text), { value: undefined }));
  on("ui.panes", () => ({ value: w.panes }));
  on("ui.focus", (_$, e) => (w.focused.push(e.element ?? ""), {}));
  on("session.surfaces", () => ({ value: w.surfaces }));
  on("session.version", () => (w.version === undefined ? { deny: "version unavailable" } : { value: { version: w.version, base: w.version } }));
  on("ui.invalidate", (_$, e, next) => {
    w.invalidations += 1;
    return next(e);
  });
  on("ui.toast", (_$, e) => (w.toasts.push(e.text), w.toastOptions.push({ timeoutMs: e.timeoutMs, place: e.place, key: e.key, priority: e.priority }), { value: undefined }));
  on("ui.blit", (_$, e) => {
    const raster = "cells" in e ? e : undefined;
    w.blits.push({ requestId: e.requestId, key: e.key, cells: raster?.cells, columns: raster?.columns, rows: raster?.rows });
    const deny = typeof w.blitDeny === "function" ? w.blitDeny("source" in e ? e.source : undefined) : w.blitDeny;
    return { value: deny === undefined ? {} : { deny, ...(w.blitFix !== undefined && { fix: w.blitFix }) } };
  });
  on("ui.status", (_$, e) => (w.statuses.push(e.text), { value: undefined }));
  on("session.messages", (_$, e) => {
    const found = e.agentId === undefined ? undefined : w.conversations.get(e.agentId);
    return { value: found ?? { deny: `no conversation for ${e.agentId ?? "main"}` } };
  });
  on("ui.selection", () => ((w.selectionReads += 1), { value: w.selection }));
  return w;
}

/** Holds every `fs.read` of the file until the returned function runs. */
export function hold(w: World, path: string): () => void {
  let release = () => {};
  w.holds.set(normalizePath(w.layout.platform, w.spelled(path)), new Promise<void>((resolve) => (release = resolve)));
  return release;
}

/**
 * Answers `$.state` from memory, with the one thing the real host does that a plugin cannot:
 * `reset` empties an atom, as /clear, /resume and /branch do. A write redraws nothing here, so
 * a test calls `redraw` on what it mounted.
 */
export function resettableState(on: On): { reset: (key: string) => void } {
  const atoms = new Map<string, StateRead>();
  const at = (e: { plugin: string; key: string }) => `${e.plugin}:${e.key}`;
  on("state.get", (_$, e) => ({ value: atoms.get(at(e)) ?? { value: undefined, version: 0 } }));
  on("state.set", (_$, e) => {
    const version = atoms.get(at(e))?.version ?? 0;
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } };
    atoms.set(at(e), { value: e.value, version: version + 1 });
    return { value: { isSet: true, version: version + 1 } };
  });
  return { reset: (key) => void atoms.delete(`${PLUGIN}:${key}`) };
}

export function write(w: World, path: string, text: string): void {
  const key = normalizePath(w.layout.platform, w.spelled(path));
  w.files.set(key, { text, mtimeMs: (w.files.get(key)?.mtimeMs ?? 1_000) + 1 });
}

/** Makes `fs.stat` report the file at `path` as a symbolic link. */
export function linkAt(w: World, path: string): void {
  w.links.add(normalizePath(w.layout.platform, w.spelled(path)));
}

/** Makes `fs.stat` answer the file at `path` with no `version`, as a stat a hook served does. */
export function withoutVersion(w: World, path: string): void {
  w.unversioned.add(normalizePath(w.layout.platform, w.spelled(path)));
}

/** Sets the mtime `fs.stat` reports for a directory, as a real one moves when an entry is added or removed. */
// The test engine implements no plugin `$.ui.focus`, so a refocus shows up as the log line it writes on refusal.
export const focusRequests = (logs: readonly string[]): string[] => logs.flatMap((line) => /^omca \w+ could not focus (\S+): no implementation for ui\.focus$/.exec(line)?.[1] ?? []);

export function touchDir(w: World, path: string, mtimeMs: number): void {
  w.dirs.set(normalizePath(w.layout.platform, w.spelled(path)), mtimeMs);
}

export const run = (args: string, columns = 120) =>
  ({
    command: "omca",
    args,
    origin: { kind: "composer" },
    presentation: { isFullscreen: true, columns },
  }) as const;

export type Size = { columns: number; rows: number; placement: "dock" | "inline"; isCapped?: true };

// The body a terminal of `columns` gives the pane: inline spans the width inside two borders,
// a dock opens at the pane's requested width inside its frame. A capped dock with its divider
// takes at most 45% of the terminal (measured: a 51-column body at 120 columns, 87 at 200);
// the terminal docks from 110 columns.
export function bodyColumns(size: Size): number {
  if (size.placement === "inline") return size.columns - 4;
  const requested = Math.max(Math.min(96, Math.max(56, Math.round(size.columns * 0.45))), Math.min(120, size.columns - 100));
  return size.isCapped ? Math.min(requested + 1, Math.floor(size.columns * 0.45)) - 3 : requested - 2;
}

export const SIZES: readonly Size[] = [
  { columns: 80, rows: 40, placement: "inline" },
  { columns: 120, rows: 40, placement: "inline" },
  { columns: 200, rows: 50, placement: "inline" },
  { columns: 80, rows: 40, placement: "dock" },
  { columns: 120, rows: 40, placement: "dock" },
  { columns: 200, rows: 50, placement: "dock" },
  { columns: 110, rows: 40, placement: "dock", isCapped: true },
  { columns: 120, rows: 40, placement: "dock", isCapped: true },
  { columns: 200, rows: 50, placement: "dock", isCapped: true },
];

export function pane<S extends RenderSurface>(surface: S, size: Size = { columns: 160, rows: 40, placement: "dock" }) {
  return {
    plugin: PLUGIN,
    surface,
    component: "Pane",
    requestId: "omca",
    viewport: { columns: size.columns, rows: size.rows },
    props: {
      title: "OMCA",
      isFocused: true,
      bodyColumns: bodyColumns(size),
      placement: size.placement,
      scroll: { offset: 0, bodyRows: size.placement === "dock" ? size.rows - 4 : 0 },
      view: {},
    },
  } as const;
}

export type Node = { type: string; props?: Record<string, unknown>; hover?: Record<string, unknown>; children?: unknown };

export const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && "type" in value;

export const childrenOf = (node: Node): unknown[] =>
  Array.isArray(node.children) ? node.children : node.children === undefined ? [] : [node.children];

/** The first element, the tree itself included, whose `key` prop is `key`. */
export function nodeByKey(element: unknown, key: string): Node | undefined {
  if (!isNode(element)) return undefined;
  if (element.props?.["key"] === key) return element;
  return childrenOf(element).reduce<Node | undefined>((found, child) => found ?? nodeByKey(child, key), undefined);
}

/** An element's text as its row reads: a Button its children or `hotkey: label`, a Box's children joined by its column gap. */
export function textOf(element: unknown): string {
  if (typeof element === "string") return element;
  if (!isNode(element)) return "";
  const line = lineCodeOf(element);
  if (line !== undefined) return line;
  if (element.type === "Button" && childrenOf(element).length === 0) {
    return typeof element.props?.["hotkey"] === "string" ? `${element.props["hotkey"]}: ${String(element.props["label"])}` : String(element.props?.["label"]);
  }
  const gap = " ".repeat(typeof element.props?.["columnGap"] === "number" ? element.props["columnGap"] : 0);
  return childrenOf(element).map(textOf).join(gap);
}

// The rows a tree draws, a column Box such as a card spread into the rows it holds.
export function spreadRows(tree: RenderElement): string[] {
  const spread = (element: unknown): string[] =>
    isNode(element) && element.type === "Box" && element.props?.["flexDirection"] === "column" ? childrenOf(element).flatMap(spread) : [textOf(element)];
  return topRows(tree).flatMap(spread);
}

export const isAscii = (row: string): boolean => [...row].every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) < 127);

export async function drain(stream: AsyncGenerator<unknown, unknown>): Promise<void> {
  for (let next = await stream.next(); next.done !== true; next = await stream.next());
}

export const usage = (input: number, output: number, model = "claude-sonnet-5-5", cacheRead = 0, cacheWrite = 0): TurnUsage => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: cacheRead,
  cache_creation_input_tokens: cacheWrite,
  model,
});

/** `10-02 09:05`, a time as the tabs draw it in the local zone. */
export const local = (iso: string): string => formatWhen(iso);

// The cells one element takes across, as the terminal lays it out: Text its string children
// (a wrapping Text its longest word, since it breaks between words),
// a Button its children or a plain `key: label`, a row Box its children and gaps, a column Box its widest child.
// Markdown wraps to the box it is given and is left out.
export function cellsAcross(element: unknown): number {
  if (typeof element === "string") return displayWidth(element);
  if (!isNode(element)) return 0;
  const props = element.props ?? {};
  switch (element.type) {
    case "Text": {
      const text = childrenOf(element).filter((child) => typeof child === "string").join("");
      if (props["wrap"] === "wrap") return Math.max(0, ...text.split(" ").map(displayWidth));
      return childrenOf(element).reduce<number>((sum, child) => sum + cellsAcross(child), 0);
    }
    case "Button": {
      if (childrenOf(element).length > 0) return childrenOf(element).reduce<number>((sum, child) => sum + cellsAcross(child), 0);
      const label = String(props["label"] ?? "");
      return displayWidth(typeof props["hotkey"] === "string" ? `${props["hotkey"]}: ${label}` : label);
    }
    case "Box": {
      const children = childrenOf(element);
      if (props["flexDirection"] === "row") {
        const gap = typeof props["columnGap"] === "number" ? props["columnGap"] : 0;
        return children.reduce<number>((sum, child) => sum + cellsAcross(child), 0) + gap * Math.max(0, children.length - 1);
      }
      return Math.max(0, ...children.map(cellsAcross));
    }
    default:
      return 0;
  }
}

export function topRows(tree: RenderElement): unknown[] {
  return isNode(tree) ? childrenOf(tree) : [];
}

const isLineCode = (element: unknown): boolean => isNode(element) && element.type === "Code" && element.props?.["wrap"] === "truncate-end";

/** A one-line Code as the terminal draws it: its source, or a Box holding only one filled to the Box's width. Undefined for anything else. */
export function lineCodeOf(element: unknown): string | undefined {
  if (!isNode(element)) return undefined;
  if (isLineCode(element)) return String(element.props?.["source"] ?? "");
  const children = childrenOf(element);
  const width = element.props?.["width"];
  if (element.type !== "Box" || typeof width !== "number" || children.length !== 1 || !isLineCode(children[0])) return undefined;
  const source = lineCodeOf(children[0]) ?? "";
  return source + " ".repeat(Math.max(0, width - displayWidth(source)));
}

/** The text of every row the pane's root column draws, Markdown and code blocks left out; a one-line Code reads as its source, filling its Box's width. */
export function rows(tree: RenderElement): string[] {
  const text = (element: unknown): string => {
    if (typeof element === "string") return element;
    if (!isNode(element)) return "";
    const props = element.props ?? {};
    const line = lineCodeOf(element);
    if (line !== undefined) return line;
    if (element.type === "Button" && childrenOf(element).length === 0) {
      const label = String(props["label"] ?? "");
      return typeof props["hotkey"] === "string" ? `${props["hotkey"]}: ${label}` : label;
    }
    if (element.type !== "Text" && element.type !== "Box" && element.type !== "Button") return "";
    const gap = " ".repeat(typeof props["columnGap"] === "number" ? props["columnGap"] : 0);
    return childrenOf(element).map(text).join(element.type === "Box" ? gap : "");
  };
  return isNode(tree) ? childrenOf(tree).map(text) : [];
}
