import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontmatter } from "./frontmatter.ts";
import { MASCOTS } from "./mascots.ts";

const AGENTS = join(import.meta.dir, "..", "..", "agents");

const doc = (...body: string[]): string => ["---", ...body, "---", "# Body", ""].join("\n");

test("scalars stay strings, keep colons and quotes inside the value, and lose one surrounding pair", () => {
  expect(
    parseFrontmatter(
      doc(
        "name: executor",
        'description: Use when asking "Where is X?": find it',
        'quoted: "a: b"',
        "single: 'plain'",
        "count: 30",
        "omitClaudeMd: true",
        "padded:    spaced out   ",
      ),
    ),
  ).toEqual({
    name: "executor",
    description: 'Use when asking "Where is X?": find it',
    quoted: "a: b",
    single: "plain",
    count: "30",
    omitClaudeMd: "true",
    padded: "spaced out",
  });
});

test("inline lists split on commas, unquote items and drop empty ones", () => {
  expect(parseFrontmatter(doc("tools: [Read, \"Grep\", 'Glob']", "none: []", "padded: [ a ,  b , ]"))).toEqual({
    tools: ["Read", "Grep", "Glob"],
    none: [],
    padded: ["a", "b"],
  });
});

test("block lists collect indented and flush items, and a key without a value is an empty list", () => {
  expect(
    parseFrontmatter(doc("disallowedTools:", "  - Write", "  - 'Edit'", "flush:", "- Agent", "empty:", "after: x")),
  ).toEqual({ disallowedTools: ["Write", "Edit"], flush: ["Agent"], empty: [], after: "x" });
});

test("blank lines and whole-line comments are skipped, and CRLF line endings parse", () => {
  expect(parseFrontmatter("---\r\n# note\r\n\r\nname: a\r\n  # indented note\r\nmodel: opus\r\n---\r\nBody")).toEqual({
    name: "a",
    model: "opus",
  });
});

test("a leading byte-order mark does not hide the block, with LF or CRLF endings", () => {
  expect(parseFrontmatter("\uFEFF---\nname: a\n---\nBody")).toEqual({ name: "a" });
  expect(parseFrontmatter("\uFEFF---\r\nname: a\r\nmodel: opus\r\n---\r\nBody")).toEqual({ name: "a", model: "opus" });
});

test("an inner --- line in the body does not extend the block", () => {
  expect(parseFrontmatter("---\nname: a\n---\ntext\n---\nmodel: x\n---\n")).toEqual({ name: "a" });
});

test.each([
  ["no frontmatter", "# Title\nname: a\n"],
  ["an unclosed block", "---\nname: a\nmodel: opus\n"],
  ["an indented opening fence", " ---\nname: a\n---\n"],
  ["an empty file", ""],
])("%s gives undefined", (_label, text) => {
  expect(parseFrontmatter(text)).toBeUndefined();
});

test("an empty block gives an empty object", () => {
  expect(parseFrontmatter("---\n---\nBody")).toEqual({});
});

test.each([
  ["a block scalar", doc("name: a", "description: >-", "  folded"), "frontmatter line 3: block scalars are not supported: description: >-"],
  ["a literal block scalar", doc("description: |"), "frontmatter line 2: block scalars are not supported: description: |"],
  ["a nested map", doc("name: a", "hooks:", "  pre:", "    run: x"), "frontmatter line 4: unsupported syntax:   pre:"],
  ["a list item before any key", doc("- a"), "frontmatter line 2: list item outside a list: - a"],
  ["a list item after a scalar", doc("name: a", "- b"), "frontmatter line 3: list item outside a list: - b"],
  ["a key without a space after the colon", doc("name:a"), "frontmatter line 2: unsupported syntax: name:a"],
  ["a stray line", doc("name: a", "just words"), "frontmatter line 3: unsupported syntax: just words"],
])("%s throws with the line number", (_label, text, message) => {
  expect(() => parseFrontmatter(text)).toThrow(message);
});

const AGENT_FIELDS: Record<string, Record<string, string | string[]>> = {
  analyzer: {
    model: "opus",
    effort: "high",
    color: "yellow",
    tools: ["Read", "Glob", "Grep", "LSP", "WebFetch", "WebSearch", "Skill", "ToolSearch", "mcp__plugin_oh-my-claudeagent_omca__*"],
    disallowedTools: ["Bash", "Write", "Edit", "NotebookEdit", "Agent"],
  },
  architect: { model: "opus", effort: "high", color: "purple", memory: "project", disallowedTools: ["Write", "Edit", "NotebookEdit", "Agent"] },
  "build-fixer": { model: "opus", effort: "medium", color: "yellow", disallowedTools: ["Agent"] },
  executor: { model: "sonnet", effort: "medium", color: "green", disallowedTools: ["Agent"] },
  explorer: {
    model: "haiku",
    effort: "medium",
    omitClaudeMd: "true",
    color: "blue",
    disallowedTools: ["Write", "Edit", "NotebookEdit", "Agent"],
  },
  orchestrator: { model: "opus", effort: "high", color: "purple", memory: "project" },
  planner: {
    model: "opus",
    effort: "high",
    color: "cyan",
    memory: "project",
    tools: [
      "Read", "Glob", "Grep", "LSP", "Edit", "Write", "Agent", "SendMessage", "AskUserQuestion", "ExitPlanMode",
      "TaskCreate", "TaskGet", "TaskList", "TaskUpdate", "WebFetch", "WebSearch", "Skill", "ToolSearch", "mcp__plugin_oh-my-claudeagent_omca__*",
    ],
    disallowedTools: ["Bash"],
  },
  researcher: {
    model: "sonnet",
    effort: "high",
    omitClaudeMd: "true",
    color: "orange",
    memory: "project",
    disallowedTools: ["Write", "Edit", "NotebookEdit", "Agent"],
  },
  reviewer: {
    model: "opus",
    effort: "high",
    color: "red",
    tools: ["Read", "Glob", "Grep", "LSP", "Edit", "Write", "WebFetch", "WebSearch", "Skill", "ToolSearch", "mcp__plugin_oh-my-claudeagent_omca__*"],
    disallowedTools: ["Bash", "Agent"],
    memory: "project",
  },
  viewer: {
    model: "opus",
    effort: "medium",
    omitClaudeMd: "true",
    color: "pink",
    disallowedTools: ["Agent", "Bash", "Edit", "Write", "Glob", "Grep", "NotebookEdit", "Skill", "PowerShell"],
  },
};

test("every agents/*.md parses to exactly its declared fields, with the description taken verbatim", () => {
  const files = readdirSync(AGENTS).filter((file) => file.endsWith(".md")).sort();
  expect(files.map((file) => file.slice(0, -".md".length))).toEqual(Object.keys(AGENT_FIELDS).sort());
  for (const file of files) {
    const name = file.slice(0, -".md".length);
    const text = readFileSync(join(AGENTS, file), "utf8");
    const description = /^description: (.*)$/m.exec(text)?.[1];
    expect(description).toBeTruthy();
    expect(parseFrontmatter(text)).toEqual({ name, description: description ?? "", ...AGENT_FIELDS[name] });
  }
});

test("every agents/*.md name has a mascot", () => {
  const files = readdirSync(AGENTS).filter((file) => file.endsWith(".md"));
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const name = parseFrontmatter(readFileSync(join(AGENTS, file), "utf8"))?.["name"];
    expect(Object.keys(MASCOTS)).toContain(String(name));
  }
});
