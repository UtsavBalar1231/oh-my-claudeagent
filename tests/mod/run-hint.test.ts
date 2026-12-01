import type { On } from "claude-code";
import { type Engine, expect, test } from "claude-code/testing";
import { PLUGIN, POSIX, world, type World, write } from "./world.ts";

const LIST = `${POSIX.home}/.claude/tasks/run-list`;
const RUN = "dotman-rewrite";

type Fields = { id: string; status?: string; run?: string };

const put = (w: World, ...tasks: readonly Fields[]) => {
  for (const { id, status = "pending", run = RUN } of tasks) {
    write(w, `${LIST}/${id}.json`, JSON.stringify({ id, subject: `Task ${id}`, description: "", activeForm: "", status, blocks: [], blockedBy: [], metadata: { run } }));
  }
};

// What the engine's own Placeholder draw was handed last: the text the hooks above it left.
const seen: { text: string | null | undefined } = { text: undefined };

function setup(on: On, env: Readonly<Record<string, string>> = {}): World {
  const w = world(on, {}, {}, { CLAUDE_CODE_TASK_LIST_ID: "run-list", ...env });
  seen.text = undefined;
  on("session.start", (_$, e) => ({ cwd: e.cwd }));
  on("command.register", (_$, e) => ({ value: { command: e.name } }));
  on("ui.render", { component: "Placeholder" }, (_$, e, next) => {
    seen.text = e.props.text;
    return next(e);
  });
  return w;
}

const start = ($: Engine) => $.session.start({ cwd: POSIX.root, surface: "terminal", isInteractive: true });

const placeholder = ($: Engine) =>
  $.ui.mount({ plugin: PLUGIN, surface: "terminal", component: "Placeholder", requestId: "placeholder", props: { text: null, sessionId: "s1", file: null } });

type Mounted = Awaited<ReturnType<typeof placeholder>>;

async function shown(mounted: Mounted): Promise<string | null | undefined> {
  await mounted.drawn();
  return seen.text;
}

test("with no task read yet the example stays unset", async ($, on) => {
  setup(on);
  expect(await shown(await placeholder($))).toBeNull();
});

test("a Placeholder mounted before session.start takes the hint once session.start reads an open run", async ($, on) => {
  const w = setup(on);
  put(w, { id: "1", status: "completed" }, { id: "2" }, { id: "3", status: "in_progress" });
  const mounted = await placeholder($);
  expect(await shown(mounted)).toBeNull();

  await start($);
  await mounted.redraw();

  expect(await shown(mounted)).toBe(`/oh-my-claudeagent:start-work continues ${RUN} (2 open)`);
});

test("the run name is cut to 40 characters with the tier's ellipsis", async ($, on) => {
  const w = setup(on);
  put(w, { id: "1", run: "a".repeat(60) });
  await start($);
  expect(await shown(await placeholder($))).toBe(`/oh-my-claudeagent:start-work continues ${"a".repeat(39)}… (1 open)`);
});

test("a run with no open tasks leaves the example unset", async ($, on) => {
  const w = setup(on);
  put(w, { id: "1", status: "completed" }, { id: "2", status: "completed" });
  await start($);
  expect(await shown(await placeholder($))).toBeNull();
});

test("OMCA_DISABLED_HOOKS=run-hint leaves the example unset", async ($, on) => {
  const w = setup(on, { OMCA_DISABLED_HOOKS: "run-hint" });
  put(w, { id: "1" });
  await start($);
  expect(await shown(await placeholder($))).toBeNull();
});
