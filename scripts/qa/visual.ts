#!/usr/bin/env bun
// Opens one view of the mod in a real Claude Code session inside tmux, against the scripted
// mock model, and saves the screen at each harness size.
//
// Usage: bun scripts/qa/visual.ts <view> [--root <dir>] [--sizes 80x24,160x30] [--out <dir>]
//
// <root>/<view>.json, root defaulting to tests/mod/visual:
//   command     text typed at the prompt, then Enter: a slash command or a prompt
//   keys        tmux send-keys arguments sent one at a time afterwards, each a key name
//               (Enter, Down, Escape, C-x) or text; none when absent. A mouse step,
//               `wheel-down*3@<text>`, `wheel-up@<text>` or `click@<text>`, with an optional
//               `:+dx,+dy`, lands on the first cell where <text> shows, moved by the offset
//   mockScript  <root>/scripts/<name>.json, the {main, subagent} turns mock-model.ts serves;
//               absent or null, every request is answered "ok"
//   fixture     <root>/fixtures/<name>/, copied as the session's cwd, with "{{cwd}}" in its
//               files replaced by that cwd; absent or null, an empty directory.
//   env         {NAME: "value"} set in the session beside the mock's variables
//   options     the plugin's user options, written as pluginConfigs["oh-my-claudeagent@inline"].options,
//               the key a --plugin-dir load reads; statuslineMode is off unless a view sets it, since
//               the mod's status line shows the session's live cost and duration
//   settings    an object merged into the session's settings.json
//   gitRemote   true makes the session's cwd its own git repository, one commit on main pushed to a
//               local bare origin
//   startDelayMs  milliseconds to wait after the prompt shows, before the first key
//   waitFor     a string or an array of strings that must all show on the screen, after the keys, before the
//               capture; the capture fails naming the one that never showed
// `--inline` drops the fullscreen setting and names the captures <view>-inline-<cols>.txt, or
// <view>-inline-<cols>x<rows>.txt with --sizes.
// Writes <root>/<view>-<cols>.txt for 80x40 (an inline pane), 120x40 and 200x50 (docked), with
// the scratch directory's random suffix and the live session's own times and costs masked. `--sizes`
// captures those sizes instead, as <out>/<view>-<cols>x<rows>.txt, out defaulting to root.
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { displayWidth } from "../../src/core/ui-kit.ts";
import { envWithout } from "../validate/core.ts";
import { cleanupOnSignal, REPO } from "./lib.ts";
import { parseScript, type Script, startServer } from "./mock-model.ts";

// A file's age reads the same in every capture at an hour.
const FIXTURE_AGE_MS = 3_600_000;
const MKDTEMP_SUFFIX = 6;
const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const MAIN_AGENT = "oh-my-claudeagent:orchestrator";
const SIZES = [
  [80, 40],
  [120, 40],
  [200, 50],
] as const;
const POLL_MS = 150;
const STABLE_POLLS = 4;
const START_TIMEOUT_MS = 90_000;
const CHANGE_TIMEOUT_MS = 3_000;
const SETTLE_TIMEOUT_MS = 30_000;
// The trust dialog is drawn before it takes keys, so a Down sent at once can be lost.
const RESEND_MS = 1_000;
const WAIT_FOR_TIMEOUT_MS = 90_000;
const EXIT_TIMEOUT_MS = 60_000;
// The input box: its top rule, then the prompt line. The trust dialog's pointer follows no rule,
// and the engine draws a no-break space after each pointer.
const PROMPT = /^─{3,}.*\n❯/m;
const TRUST = /Yes, I trust this (?:folder|repository)/;
const TRUST_SELECTED = /❯\s*Yes, I trust this (?:folder|repository)/;
const TRUST_UNSELECTED = /❯\s*No, exit/;

export type View = {
  command: string;
  keys: string[];
  mockScript: string | null;
  fixture: string | null;
  env?: Record<string, string>;
  options?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  gitRemote?: true;
  startDelayMs?: number;
  waitFor?: string[];
};

export const INLINE_PLUGIN_KEY = "oh-my-claudeagent@inline";

const MOUSE = /^(wheel-up|wheel-down|click)(?:\*(\d+))?@(.+?)(?::([+-]\d+),([+-]\d+))?$/;

/**
 * The SGR mouse reports for a mouse step, or undefined for a key: a wheel tick per count, or a
 * press and release, at the first cell where the anchor shows on `screen`, moved by the offset.
 */
export function mouseReports(step: string, screen: string): string[] | undefined {
  const match = MOUSE.exec(step);
  if (match === null) return undefined;
  const [, kind, count = "1", anchor = "", dx = "0", dy = "0"] = match;
  const lines = screen.split("\n");
  const row = lines.findIndex((line) => line.includes(anchor));
  if (row === -1) throw new Error(`no "${anchor}" on the screen for the step ${step}`);
  const line = lines[row] ?? "";
  const at = `${displayWidth(line.slice(0, line.indexOf(anchor))) + Number(dx) + 1};${row + Number(dy) + 1}`;
  if (kind === "click") return [`\x1b[<0;${at}M\x1b[<0;${at}m`];
  return Array.from({ length: Number(count) }, () => `\x1b[<${kind === "wheel-up" ? 64 : 65};${at}M`);
}

export function parseSizes(text: string): [number, number][] {
  return text.split(",").map((size) => {
    const match = /^(\d+)x(\d+)$/.exec(size.trim());
    if (match === null) throw new Error(`a size is <columns>x<rows>, not "${size}"`);
    return [Number(match[1]), Number(match[2])];
  });
}

// While a tool call waits on a dialog, the engine blinks the bullet that leads its line, so two
// captures of an unchanged screen differ there; the settle check compares them with it masked.
export const withoutBlink = (screen: string): string => screen.replace(/^● /gm, "  ");

const isName = (value: unknown): value is string => typeof value === "string" && /^[\w.-]+$/.test(value);

export function parseView(text: string): View {
  const raw: unknown = JSON.parse(text);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("a view must be a JSON object");
  const fields = new Map<string, unknown>(Object.entries(raw));
  const command = fields.get("command");
  const keys = fields.get("keys") ?? [];
  const mockScript = fields.get("mockScript") ?? null;
  const fixture = fields.get("fixture") ?? null;
  if (typeof command !== "string" || command === "") throw new Error('"command" must be a non-empty string');
  if (!Array.isArray(keys) || !keys.every((key) => typeof key === "string" && key !== "")) {
    throw new Error('"keys" must be an array of non-empty strings');
  }
  if (mockScript !== null && !isName(mockScript)) throw new Error('"mockScript" must be a file name or null');
  if (fixture !== null && !isName(fixture)) throw new Error('"fixture" must be a directory name or null');
  const env = fields.get("env");
  const options = fields.get("options");
  const settings = fields.get("settings");
  const gitRemote = fields.get("gitRemote");
  const startDelayMs = fields.get("startDelayMs");
  const waitFor = fields.get("waitFor");
  const view: View = { command, keys, mockScript, fixture };
  if (env !== undefined) {
    if (!isObject(env) || !Object.entries(env).every(([name, value]) => /^[A-Za-z_]\w*$/.test(name) && typeof value === "string")) {
      throw new Error('"env" must be an object of string values named like variables');
    }
    view.env = env as Record<string, string>;
  }
  if (options !== undefined) {
    if (!isObject(options)) throw new Error('"options" must be an object');
    view.options = options;
  }
  if (settings !== undefined) {
    if (!isObject(settings)) throw new Error('"settings" must be an object');
    view.settings = settings;
  }
  if (gitRemote !== undefined) {
    if (typeof gitRemote !== "boolean") throw new Error('"gitRemote" must be a boolean');
    if (gitRemote) view.gitRemote = true;
  }
  if (startDelayMs !== undefined) {
    if (typeof startDelayMs !== "number" || !Number.isInteger(startDelayMs) || startDelayMs < 0) {
      throw new Error('"startDelayMs" must be a non-negative integer');
    }
    view.startDelayMs = startDelayMs;
  }
  if (waitFor !== undefined) {
    const texts = Array.isArray(waitFor) ? waitFor : [waitFor];
    if (texts.length === 0 || !texts.every((text) => typeof text === "string" && text !== "")) {
      throw new Error('"waitFor" must be a non-empty string or an array of non-empty strings');
    }
    view.waitFor = texts as string[];
  }
  return view;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function sessionSettings(view: View, inline: boolean): Record<string, unknown> {
  return {
    ...(inline ? {} : { tui: "fullscreen" }),
    prefersReducedMotion: true,
    agent: MAIN_AGENT,
    ...view.settings,
    pluginConfigs: { [INLINE_PLUGIN_KEY]: { options: { statuslineMode: "off", ...view.options } } },
  };
}

export const captureName = (name: string, cols: number, rows: number, sized: boolean, inline: boolean): string =>
  `${name}${inline ? "-inline" : ""}-${cols}${sized ? `x${rows}` : ""}.txt`;

/** Makes `cwd` its own repository with one commit on main, pushed to a bare `origin` beside it in `scratch`. */
export function addGitRemote(cwd: string, scratch: string): void {
  const remote = join(scratch, "remote.git");
  const git = (dir: string, ...args: string[]): void => {
    const { exitCode, stderr } = Bun.spawnSync(
      ["git", "-c", "user.name=visual", "-c", "user.email=visual@example.invalid", "-c", "commit.gpgsign=false", "-C", dir, ...args],
      { env: sessionEnv(), stdout: "pipe", stderr: "pipe" },
    );
    if (exitCode !== 0) throw new Error(`git ${args.join(" ")} exited ${exitCode}: ${stderr.toString().trim()}`);
  };
  mkdirSync(remote);
  git(remote, "init", "-q", "--bare");
  git(cwd, "init", "-q", "-b", "main");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "--allow-empty", "-m", "first");
  git(cwd, "remote", "add", "origin", remote);
  git(cwd, "push", "-q", "-u", "origin", "main");
}

export function copyFixture(from: string, to: string): void {
  cpSync(from, to, { recursive: true });
  const changed = new Date(Date.now() - FIXTURE_AGE_MS);
  for (const entry of readdirSync(to, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const text = readFileSync(path, "utf8");
    if (text.includes("{{cwd}}")) writeFileSync(path, text.replaceAll("{{cwd}}", to));
    utimesSync(path, changed, changed);
  }
}

export const sessionEnv = (): Record<string, string> => envWithout(/^(CLAUDE|ANTHROPIC|TMUX|OMCA)/);

/** The screen with the random suffix `mkdtemp` gave `scratch` replaced by as many X, so a capture does not change from run to run. */
export const maskScratch = (screen: string, scratch: string): string => screen.replaceAll(basename(scratch).slice(-MKDTEMP_SUFFIX), "X".repeat(MKDTEMP_SUFFIX));

const digitsOut = (text: string): string => text.replace(/\d/g, "N");

// The line that closes a turn: Claude Code's random verb, the clock it ended at and its engine cost,
// which counts whatever background agents spent before the turn ended. A line that waits on agents
// keeps its words. A docked pane's border keeps its column.
function maskTurnLine(line: string): string {
  const at = line.indexOf("✻ ");
  if (at === -1 || !/^✻ \p{Lu}\p{L}+ for /u.test(line.slice(at))) return line;
  const border = line.indexOf("│", at);
  const head = border === -1 ? line : line.slice(0, border);
  const masked = head
    .replace(/✻ (?!Waiting )\p{Lu}\p{L}+ for /u, "✻ Worked for ")
    .replace(/( · done )\d{1,2}:\d{2}(?: [AP]M)?/, "$1HH:MM")
    .replace(/( out · )\$\d+\.\d+/, "$1$X.XX");
  if (border === -1) return masked;
  const kept = masked.trimEnd();
  return `${kept}${" ".repeat(Math.max(0, displayWidth(head) - displayWidth(kept)))}${line.slice(border)}`;
}

/**
 * The screen with the live session's own values fixed: the turn line (see maskTurnLine), the Doctor's check time, the seconds a running agent has
 * run, in an OMCA lane, in an agent page's header and in Claude Code's task list, spinner and tool
 * lines, the spinner's verb, which Claude Code picks at random, an agent page's start time and its
 * tool calls' durations, a subagent's token count, whose requests
 * vary by a few hundred tokens from run to run, and a turn line's tokens, which the mock sizes
 * from the request and so move with every change to a prompt the plugin sends, a turn line's cost
 * when a wrap leaves it on its own line, and the clock the expanded view draws before a model name.
 */
export const maskLive = (screen: string): string =>
  screen
    .replace(/([A-Z][a-z]+… \()(\d+s · [↑↓] [\d.]+[kM]? tokens\))( *)/g, (_match: string, verb: string, counts: string, spaces: string) =>
      `Working… (${counts}${spaces === "" ? "" : " ".repeat(Math.max(1, spaces.length + verb.length - "Working… (".length))}`,
    )
    .replace(/\b((?:running|low|medium|high|xhigh|max) +)(\d+s)\b/g, (_match: string, lead: string, took: string) => `${lead}${digitsOut(took)}`)
    .replace(/\b\d+s · [↑↓]/g, digitsOut)
    .replace(/\brunning · \d+s\b/g, digitsOut)
    .replace(/· \d+s…/g, digitsOut)
    .replace(/\(\d+s\)/g, digitsOut)
    .replace(/\b\d+(?:\.\d+)?[kM]? tokens\b/g, digitsOut)
    .replace(/\b\d+(?:\.\d+)?[kM]?[  ]in[  ]\d+(?:\.\d+)?[kM]?[  ]out\b/g, digitsOut)
    .split("\n")
    .map(maskTurnLine)
    .join("\n")
    .replace(/( out · )\$\d+\.\d+/g, "$1$X.XX")
    .replace(/\b\d{1,2}:\d{2} [AP]M(?= [a-z][\w.]*-[\w.-]+$)/gm, (match: string) => `${" ".repeat(match.length - 5)}HH:MM`)
    .replace(/checked \d\d:\d\d/g, "checked HH:MM")
    .replace(/started \d\d:\d\d/g, "started HH:MM")
    .replace(/ +\d+ms\b/g, (match: string) => `${" ".repeat(match.length - 3)}Nms`);

// The settle check compares screens with the blink and the live values masked: a running agent's
// elapsed seconds tick on several lines out of phase, and no pause between them is long enough to read as still.
const steady = (screen: string): string => withoutBlink(maskLive(screen));

export const mockEnv = (port: number | undefined): Record<string, string> => ({
  DISABLE_AUTOUPDATER: "1",
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
  ANTHROPIC_AUTH_TOKEN: "mock-key",
});

export const mockSessionEnv = (port: number | undefined): string[] =>
  Object.entries(mockEnv(port)).flatMap(([name, value]) => ["-e", `${name}=${value}`]);

export const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

// Claude Code clamps to 256 colors inside tmux unless CLAUDE_CODE_TMUX_TRUECOLOR is set, so a
// capture would hold approximations of the theme's colors. tmux's default TERM=screen drops
// italics, tmux passes 24-bit color to an attached terminal only with its RGB feature, and
// Claude Code shows a hint row when tmux has focus events off.
export const TRUECOLOR_ENV = ["-e", "CLAUDE_CODE_TMUX_TRUECOLOR=1", "-e", "COLORTERM=truecolor"] as const;
export const TERMINAL_OPTIONS = [
  "set-option", "-g", "default-terminal", "tmux-256color", ";",
  "set-option", "-ga", "terminal-features", "*:RGB", ";",
  "set-option", "-g", "focus-events", "on", ";",
] as const;

export class Tmux {
  readonly socket: string;
  readonly flags: readonly string[];
  readonly target = "visual";

  constructor(socket: string, flags: readonly string[] = []) {
    this.socket = socket;
    this.flags = flags;
  }

  run(args: readonly string[]): string {
    const result = Bun.spawnSync(["tmux", "-L", this.socket, ...this.flags, ...args], { env: sessionEnv() });
    if (result.exitCode !== 0) throw new Error(`tmux ${args[0]}: ${result.stderr.toString().trim()}`);
    return result.stdout.toString();
  }

  screen(): string {
    return this.run(["capture-pane", "-p", "-t", this.target]);
  }

  styledScreen(): string {
    return this.run(["capture-pane", "-p", "-e", "-N", "-t", this.target]);
  }

  send(...keys: string[]): void {
    this.run(["send-keys", "-t", this.target, ...keys]);
  }

  async waitFor(isReady: (screen: string) => boolean, timeoutMs: number, what: string): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const screen = this.screen();
      if (isReady(screen)) return screen;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; the screen was:\n${screen}`);
      await Bun.sleep(POLL_MS);
    }
  }

  /** The screen once it holds every text, or an error naming the first one missing after `timeoutMs`. */
  async waitForText(texts: readonly string[], timeoutMs: number): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const screen = this.screen();
      const missing = texts.find((text) => !screen.includes(text));
      if (missing === undefined) return screen;
      if (Date.now() > deadline) throw new Error(`timed out waiting for "${missing}" to show; the screen was:\n${screen}`);
      await Bun.sleep(POLL_MS);
    }
  }

  async settle(before: string): Promise<string> {
    const settled = steady(before);
    await this.waitFor((screen) => steady(screen) !== settled, CHANGE_TIMEOUT_MS, "a change").catch(() => before);
    let last = steady(this.screen());
    let stable = 0;
    return this.waitFor(
      (screen) => {
        const masked = steady(screen);
        stable = masked === last ? stable + 1 : 0;
        last = masked;
        return stable >= STABLE_POLLS;
      },
      SETTLE_TIMEOUT_MS,
      "the screen to settle",
    );
  }
}

// Claude Code writes its plugin data directory while it exits, so the scratch directory is
// removed only once the process is gone.
export async function exited(pid: number): Promise<void> {
  const deadline = Date.now() + EXIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await Bun.sleep(POLL_MS);
  }
  throw new Error(`claude (pid ${pid}) did not exit within ${EXIT_TIMEOUT_MS} ms`);
}

export async function teardown(...steps: Array<() => unknown>): Promise<void> {
  let failure: { error: unknown } | undefined;
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure !== undefined) throw failure.error;
}

// Answers the folder-trust dialog when it shows, then waits for the input box and a still screen.
export async function reachPrompt(tmux: Tmux): Promise<void> {
  const first = await tmux.waitFor(
    (screen) => TRUST.test(screen) || PROMPT.test(screen),
    START_TIMEOUT_MS,
    "the folder-trust dialog or the prompt",
  );
  if (TRUST.test(first)) {
    let sentAt = 0;
    await tmux.waitFor(
      (screen) => {
        if (TRUST_SELECTED.test(screen)) return true;
        if (Date.now() - sentAt > RESEND_MS && TRUST_UNSELECTED.test(screen)) {
          tmux.send("Down");
          sentAt = Date.now();
        }
        return false;
      },
      START_TIMEOUT_MS,
      "the trust answer to be selected",
    );
    tmux.send("Enter");
  }
  await tmux.waitFor((screen) => PROMPT.test(screen), START_TIMEOUT_MS, "the input prompt");
  await tmux.settle(tmux.screen());
}

async function captureAt(view: View, root: string, cols: number, rows: number, inline: boolean): Promise<string> {
  const scratch = mkdtempSync(join(tmpdir(), `omca-visual-${cols}x${rows}-`));
  const cwd = join(scratch, "cwd");
  const config = join(scratch, "config");
  const script: Script =
    view.mockScript === null
      ? { main: [], subagent: [] }
      : parseScript(readFileSync(join(root, "scripts", `${view.mockScript}.json`), "utf8"));
  const mock = startServer({ port: 0, script });
  const tmux = new Tmux(`omca-visual-${process.pid}`);
  let claudePid: number | undefined;
  const stop = () =>
    teardown(
      () => Bun.spawnSync(["tmux", "-L", tmux.socket, "kill-server"], { env: sessionEnv() }),
      () => claudePid !== undefined && exited(claudePid),
      () => mock.stop(true),
      () => rmSync(scratch, { recursive: true, force: true }),
    );
  const release = cleanupOnSignal(stop);
  try {
    if (view.fixture === null) mkdirSync(cwd);
    else copyFixture(join(root, "fixtures", view.fixture), cwd);
    if (view.gitRemote) addGitRemote(cwd, scratch);
    mkdirSync(config);
    writeFileSync(join(config, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true }));
    writeFileSync(join(config, "settings.json"), JSON.stringify(sessionSettings(view, inline)));
    // Claude Code warns, on machines with a ~/.claude/CLAUDE.md, that it no longer loads under CLAUDE_CONFIG_DIR
    // unless the config's CLAUDE.md imports it.
    writeFileSync(join(config, "CLAUDE.md"), "@~/.claude/CLAUDE.md\n");
    const claude = `claude --plugin-dir ${quote(REPO)} --session-id ${SESSION_ID} --permission-mode default`;
    tmux.run([
      ...TERMINAL_OPTIONS,
      "new-session", "-d", "-s", tmux.target, "-x", String(cols), "-y", String(rows), "-c", cwd,
      "-e", `CLAUDE_CONFIG_DIR=${config}`,
      ...TRUECOLOR_ENV,
      ...mockSessionEnv(mock.port),
      ...Object.entries(view.env ?? {}).flatMap(([name, value]) => ["-e", `${name}=${value}`]),
      claude,
    ]);
    claudePid = Number(tmux.run(["display-message", "-p", "-t", tmux.target, "#{pane_pid}"]).trim());
    await reachPrompt(tmux);
    if (view.startDelayMs !== undefined) await Bun.sleep(view.startDelayMs);

    tmux.send("-l", view.command);
    const typed = await tmux.waitFor(
      (screen) => screen.includes(view.command.slice(0, 20)),
      START_TIMEOUT_MS,
      "the command to be typed",
    );
    tmux.send("Enter");
    let screen = await tmux.settle(typed);
    for (const key of view.keys) {
      for (const report of mouseReports(key, screen) ?? []) {
        tmux.send("-l", report);
        screen = await tmux.settle(screen);
      }
      if (MOUSE.test(key)) continue;
      tmux.send(key);
      screen = await tmux.settle(screen);
    }
    if (view.waitFor !== undefined) {
      await tmux.waitForText(view.waitFor, WAIT_FOR_TIMEOUT_MS);
      screen = await tmux.settle(screen);
    }
    return maskLive(maskScratch(screen, scratch));
  } finally {
    release();
    await stop();
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: "string", default: join(REPO, "tests", "mod", "visual") },
      sizes: { type: "string" },
      out: { type: "string" },
      inline: { type: "boolean", default: false },
    },
  });
  const [name] = positionals;
  if (name === undefined || !isName(name)) {
    console.error("usage: bun scripts/qa/visual.ts <view> [--root <dir>] [--sizes 80x24,160x30] [--out <dir>] [--inline]");
    process.exit(2);
  }
  const view = parseView(readFileSync(join(values.root, `${name}.json`), "utf8"));
  const sizes = values.sizes === undefined ? SIZES : parseSizes(values.sizes);
  const dir = values.out ?? values.root;
  mkdirSync(dir, { recursive: true });
  for (const [cols, rows] of sizes) {
    const out = join(dir, captureName(name, cols, rows, values.sizes !== undefined, values.inline));
    writeFileSync(out, await captureAt(view, values.root, cols, rows, values.inline));
    console.log(out);
  }
}
