import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { isHookDisabled } from "../../src/core/kill-switch.ts";
import { homeDir, type Platform, samePath, toPlatform } from "../../src/core/path.ts";
import { docPart, pack, type Part, parseRule, type Rule, rulePart } from "../../src/core/rules.ts";
import { inputText } from "../../src/core/tool-input.ts";
import { gitWorktreeRoots } from "../io.ts";
import { pluginRoot } from "../plugin-root.ts";
import type { Handler } from "./registry.ts";
import { agentKey, MAIN_THREAD } from "./session-state.ts";

type RuleFile = { readonly path: string; mtimeMs: number | undefined; rule: Rule | undefined };
type Group = { readonly key: string; readonly parts: readonly Part[] };

const PLATFORM = toPlatform(process.platform);
const indexes = new Map<string, { stamp: string; files: RuleFile[] }>();

const statOf = (path: string) => statSync(path, { throwIfNoEntry: false });
const isFile = (path: string): boolean => statOf(path)?.isFile() === true;
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export function* upTo(platform: Platform, dir: string, root: string): Generator<string> {
  for (let current = dir; ; current = dirname(current)) {
    yield current;
    if (samePath(platform, current, root) || dirname(current) === current) return;
  }
}

// A linked worktree's `.git` is a file, so this tests for any entry, and a file inside a
// worktree never takes its rules or AGENTS.md from the repository the worktree belongs to.
function gitRootOf(dir: string): string | undefined {
  for (let current = dir; dirname(current) !== current; current = dirname(current)) {
    if (existsSync(join(current, ".git"))) return current;
  }
  return undefined;
}

const isWithin = (path: string, root: string): boolean => [...upTo(PLATFORM, path, root)].some((dir) => samePath(PLATFORM, dir, root));

function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

const WORKTREE_REFRESH_MS = 60_000;
const ownedRoots = new Map<string, { at: number; roots: string[] }>();

// The session's project and every worktree git lists for its repository, deepest first.
function rootsOf(root: string, now: number): string[] {
  const held = ownedRoots.get(root);
  if (held !== undefined && now - held.at < WORKTREE_REFRESH_MS) return held.roots;
  const roots = [...new Set([realPath(root), ...gitWorktreeRoots(root)])].sort((a, b) => b.length - a.length);
  ownedRoots.set(root, { at: now, roots });
  return roots;
}

// Docs and project rules come only from the session's project or a worktree of its repository:
// reading a file in another repository injects none of that repository's text. Inside the owning
// root the walk stops at the nearest `.git`, so a nested repository or worktree takes its own.
function projectRootOf(dir: string, roots: readonly string[]): string | undefined {
  const owner = roots.find((root) => isWithin(dir, root));
  if (owner === undefined) return undefined;
  const found = gitRootOf(dir);
  return found !== undefined && isWithin(found, owner) ? found : owner;
}

function listRuleFiles(dirs: readonly string[]): RuleFile[] {
  const seen = new Set<string>();
  const files: RuleFile[] = [];
  for (const dir of dirs) {
    if (statOf(dir)?.isDirectory() !== true) continue;
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (!name.endsWith(".md") || seen.has(name) || !isFile(path)) continue;
      seen.add(name);
      files.push({ path, mtimeMs: Number.NaN, rule: undefined });
    }
  }
  return files;
}

function rulesOf(root: string): RuleFile[] {
  const dirs = [join(root, ".omca", "rules"), join(pluginRoot(), "rules")];
  const key = dirs.join("\0");
  const stamp = dirs.map((dir) => statOf(dir)?.mtimeMs).join("\0");
  let index = indexes.get(key);
  if (index?.stamp !== stamp) {
    index = { stamp, files: listRuleFiles(dirs) };
    indexes.set(key, index);
  }
  // Editing a rule in place leaves its directory's mtime alone, so each file is checked too.
  for (const file of index.files) {
    const mtimeMs = statOf(file.path)?.mtimeMs;
    if (mtimeMs === file.mtimeMs) continue;
    file.mtimeMs = mtimeMs;
    file.rule = mtimeMs === undefined ? undefined : parseRule(readFileSync(file.path, "utf8"));
  }
  return index.files;
}

const MEMORY_FILES = ["CLAUDE.md", join(".claude", "CLAUDE.md"), "CLAUDE.local.md"];

const hasProjectClaudeMd = (dir: string, root: string): boolean =>
  [...upTo(PLATFORM, dir, root)].some((current) => MEMORY_FILES.some((name) => isFile(join(current, name))));

// The text Claude Code reads imports from: a memory file without its fenced code (three or more
// backticks or tildes, closed by a run as long, or open to the end), indented code, HTML comments and
// code spans. Each unclear form counts as code, so a doubtful import is injected again, not lost.
function proseOf(text: string): string {
  const lines: string[] = [];
  let fence: string | undefined;
  for (const line of text.replace(/<!--[\s\S]*?(?:-->|$)/g, "").split(/\r?\n/)) {
    const run = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== undefined) {
      if (run !== undefined && run[0] === fence[0] && run.length >= fence.length && line.trim() === run) fence = undefined;
    } else if (run !== undefined) fence = run;
    else if (!/^( {4}|\t)/.test(line)) lines.push(line.replace(/(`+)[\s\S]*?\1/g, ""));
  }
  return lines.join("\n");
}

// The `@` imports of a memory file, resolved against its folder or, for `~/`, the home folder. A
// trailing period stays part of the path, as the floor client reads it.
function importsOf(text: string, base: string): string[] {
  const home = homeDir(process.env);
  return [...proseOf(text).matchAll(/(?:^|\s)@(\S+)/g)].flatMap((match) => {
    const target = match[1] ?? "";
    if (target.startsWith("~/")) return home === undefined ? [] : [realPath(join(home, target.slice(2)))];
    return [realPath(isAbsolute(target) ? target : join(base, target))];
  });
}

// Claude Code loads an AGENTS.md that a CLAUDE.md on the path imports, or that a CLAUDE.md links to,
// along with that CLAUDE.md.
function importedByMemory(dir: string, root: string): string[] {
  return [...upTo(PLATFORM, dir, root)].flatMap((current) =>
    MEMORY_FILES.flatMap((name) => {
      const path = join(current, name);
      return isFile(path) ? [realPath(path), ...importsOf(readFileSync(path, "utf8"), dirname(path))] : [];
    }),
  );
}

function docGroups(fileDir: string, root: string, injected: ReadonlySet<string>, isMain: boolean): Group[] {
  // Native AGENTS.md loading is documented as active only while no project CLAUDE.md is on the
  // path, and no hook-readable signal says whether it is live, so skipping is opt-in.
  const names = process.env.OMCA_NATIVE_AGENTS_MD === "1" && !hasProjectClaudeMd(fileDir, root) ? ["README.md"] : ["AGENTS.md", "README.md"];
  // A subagent can start without the project CLAUDE.md (Explore, Plan, an `omitClaudeMd` agent, a
  // worktree), so only the main conversation counts on what it imports.
  let imported: string[] | undefined;
  const isImported = (path: string): boolean => isMain && (imported ??= importedByMemory(fileDir, root)).some((target) => samePath(PLATFORM, target, realPath(path)));
  return [...upTo(PLATFORM, fileDir, root)].flatMap((dir) => {
    const key = `dir\0${dir}\0${statOf(join(dir, "AGENTS.md"))?.mtimeMs ?? ""}`;
    if (injected.has(key)) return [];
    const parts = names.flatMap((name) => {
      const path = join(dir, name);
      if (!isFile(path) || (name === "AGENTS.md" && isImported(path))) return [];
      return [docPart({ name, dir, path }, readFileSync(path, "utf8"))];
    });
    return parts.length === 0 ? [] : [{ key, parts }];
  });
}

function ruleGroups(fileName: string, root: string, injected: ReadonlySet<string>): Group[] {
  return rulesOf(root).flatMap(({ path, rule }) => {
    if (rule === undefined || !new Bun.Glob(rule.pattern).match(fileName)) return [];
    const key = `rule\0${path}\0${sha256(rule.body)}`;
    return injected.has(key) ? [] : [{ key, parts: [rulePart(rule, path)] }];
  });
}

export const handle: Handler = (payload, { root, now, session }) => {
  const tool = payload.tool_name;
  if ((tool !== "Read" && tool !== "Write" && tool !== "Edit") || isHookDisabled(process.env.OMCA_DISABLED_HOOKS, "context-injector")) return;
  const filePath = inputText(payload.tool_input, "file_path");
  if (!isAbsolute(filePath) || !isFile(filePath)) return;
  const fileDir = realPath(dirname(filePath));
  const projectRoot = projectRootOf(fileDir, rootsOf(root, now));
  const injected = session === undefined ? new Set<string>() : (session.injectedContext ??= new Set());
  const groups = [
    ...(tool === "Read" && projectRoot !== undefined ? docGroups(fileDir, projectRoot, injected, agentKey(payload.agent_id) === MAIN_THREAD) : []),
    ...ruleGroups(basename(filePath), projectRoot ?? root, injected),
  ];
  const { context, kept } = pack(groups.flatMap(({ parts }) => parts));
  for (const { key, parts } of groups) if (parts.every((part) => kept.has(part))) injected.add(key);
  return context === "" ? undefined : { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: context } };
};
