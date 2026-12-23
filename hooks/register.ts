import type { EngineInterface, EventResult, PluginOptions, ProcessRunInit, Register } from "claude-code";
import { agentLive } from "./agent-live.ts";
import { agentRows } from "./agent-rows.ts";
import { agentsTracker, forgetCall, isKeptShape, keepLive, settle } from "./agents-tracker.ts";
import { band } from "./band.ts";
import { bashGuard } from "./bash-guard.ts";
import { blockerRows } from "./blocker-rows.ts";
import { briefRows } from "./brief-rows.ts";
import { completion } from "./completion.ts";
import { dispatch, dispatchStream, featuresFor, type Input } from "./dispatch.ts";
import { footer } from "./footer.ts";
import { keywordPaint } from "./keyword-paint.ts";
import { type Host, type Options, reason } from "./host.ts";
import { metrics } from "./metrics.ts";
import { modMarker } from "./mod-marker.ts";
import { notify } from "./notify.ts";
import { router } from "./omca-router.ts";
import { refusalRecovery } from "./refusal-recovery.ts";
import { reportReceipts } from "./report-receipts.ts";
import { pane } from "./pane.ts";
import { projectRoot } from "./project-root.ts";
import { groupRows } from "./group-rows.ts";
import { serverCheck } from "./server-check.ts";
import { statusLine } from "./status-line.ts";
import { TASK_COMMAND, taskList } from "./task-list.ts";
import { taskRows } from "./task-rows.ts";
import { taskTools } from "./task-tools.ts";

function bindHost($: EngineInterface, options: Options): Host {
  // Named keys: `claude plugin validate` reports "may use terminal/sandbox on $.process" for a passed-through or spread init,
  // and the engine reads a key whose value is `undefined` as absent.
  const run: Host["process"]["run"] = (argv, init) =>
    $.process.run(argv, { cwd: init?.cwd, env: init?.env, timeoutMs: init?.timeoutMs } as ProcessRunInit);
  return {
    options,
    plugin: { name: $.plugin.name, root: $.plugin.root },
    log: (text) => $.ui.log(text, { to: "debug" }),
    env: {
      HOME: () => $.env.get("HOME"),
      USERPROFILE: () => $.env.get("USERPROFILE"),
      HOMEDRIVE: () => $.env.get("HOMEDRIVE"),
      HOMEPATH: () => $.env.get("HOMEPATH"),
      CLAUDE_CONFIG_DIR: () => $.env.get("CLAUDE_CONFIG_DIR"),
      CLAUDE_CODE_TASK_LIST_ID: () => $.env.get("CLAUDE_CODE_TASK_LIST_ID"),
      OMCA_TASK_LIST_OWNER: () => $.env.get("OMCA_TASK_LIST_OWNER"),
      CLAUDE_CODE_ENABLE_TODO_TOOLS: () => $.env.get("CLAUDE_CODE_ENABLE_TODO_TOOLS"),
      CLAUDE_CODE_ENABLE_TASKS: () => $.env.get("CLAUDE_CODE_ENABLE_TASKS"),
      OMCA_GLYPHS: () => $.env.get("OMCA_GLYPHS"),
      OMCA_DISABLED_HOOKS: () => $.env.get("OMCA_DISABLED_HOOKS"),
      CLAUDE_CODE_SUBAGENT_MODEL_FORCE: () => $.env.get("CLAUDE_CODE_SUBAGENT_MODEL_FORCE"),
      CLAUDE_CODE_EFFORT_LEVEL: () => $.env.get("CLAUDE_CODE_EFFORT_LEVEL"),
      CLAUDE_AFK_TIMEOUT_MS: () => $.env.get("CLAUDE_AFK_TIMEOUT_MS"),
    },
    fs: {
      read: (path) => $.fs.read(path),
      write: (path, text) => $.fs.write(path, text),
      writeIf: (path, text, ifVersion) => $.fs.write(path, text, { ifVersion }),
      rename: (from, to) => $.fs.rename(from, to),
      copy: (from, to) => $.fs.copy(from, to),
      remove: (path) => $.fs.remove(path),
      stat: (path, options) => $.fs.stat(path, options),
      list: (path) => $.fs.list(path),
      exists: (path) => $.fs.exists(path),
    },
    process: { run },
    mcp: { connect: (server) => $.mcp.connect(server) },
    ui: {
      say: (text) => $.ui.log(text),
      open: (args) => $.ui.open(args),
      panes: () => $.ui.panes(),
      invalidate: () => $.ui.invalidate("ui.render"),
      focus: (args) => $.ui.focus(args),
      resolve: (e) => $.ui.resolve(e),
      copy: (args) => $.ui.copy(args),
      toast: (text, toastOptions) => $.ui.toast(text, toastOptions),
      notify: (text, options) => $.ui.notify(text, options),
      cancelNotify: (key) => $.ui.cancelNotify(key),
      blit: (args) => $.ui.blit(args),
      view: (args) => $.ui.view(args),
      status: (text) => $.ui.status(text),
    },
    session: {
      appendTaskRow: (text, data) =>
        $.session.append({ message: { type: "system", name: "oh-my-claudeagent.taskrow", content: [{ type: "text", text }], data } }),
      id: () => $.session.id(),
      // The omca server names its root by `git rev-parse --show-toplevel`; a launch from a subdirectory must find the same `.omca/`.
      root: () => $.session.root().then((started) => projectRoot(started, run)),
      cwd: () => $.session.cwd(),
      model: () => $.session.model(),
      info: () => $.session.info(),
      surfaces: () => $.session.surfaces(),
      usage: (args) => $.session.usage(args),
      version: () => $.session.version(),
      transcript: (args) => $.session.messages(args),
    },
    settings: { read: (args) => $.settings.read(args) },
    tool: { list: () => $.tool.list() },
    enableTaskTools: () => $.env.set("CLAUDE_CODE_ENABLE_TODO_TOOLS", "1"),
    nameTaskList: (id) => $.env.set("CLAUDE_CODE_TASK_LIST_ID", id),
    ownTaskList: (owner) => $.env.set("OMCA_TASK_LIST_OWNER", owner),
    agent: { list: () => $.agent.list() },
    command: { register: (spec) => $.command.register(spec) },
    clock: {
      now: () => $.clock.now(),
      after: (ms, fn) => $.clock.after(ms, fn),
      every: (ms, fn) => $.clock.every(ms, fn),
    },
    prompt: {
      fill: (args) => $.prompt.fill(args),
      submit: (args) => $.prompt.submit(args),
      read: () => $.prompt.read(),
      paint: (args) => $.prompt.paint(args),
    },
    state: {
      agents: {
        get: () => $.state.get({ plugin: "oh-my-claudeagent", key: "agents" }),
        set: (value, setOptions) =>
          $.state.set({ plugin: "oh-my-claudeagent", key: "agents" }, value, { ...setOptions, lasts: "transcript" }),
      },
      lanes: {
        get: () => $.state.get({ plugin: "oh-my-claudeagent", key: "lanes" }),
        set: (value, setOptions) =>
          $.state.set({ plugin: "oh-my-claudeagent", key: "lanes" }, value, { ...setOptions, lasts: "transcript" }),
      },
      nextActions: {
        get: () => $.state.get({ plugin: "oh-my-claudeagent", key: "nextActions" }),
        set: (value, setOptions) =>
          $.state.set({ plugin: "oh-my-claudeagent", key: "nextActions" }, value, setOptions),
      },
      band: {
        get: () => $.state.get({ plugin: "oh-my-claudeagent", key: "band" }),
        set: (value, setOptions) => $.state.set({ plugin: "oh-my-claudeagent", key: "band" }, value, setOptions),
      },
      pane: {
        get: () => $.state.get({ plugin: "oh-my-claudeagent", key: "pane" }),
        set: (value, setOptions) => $.state.set({ plugin: "oh-my-claudeagent", key: "pane" }, value, setOptions),
      },
      tasks: {
        get: () => $.state.get({ plugin: "oh-my-claudeagent", key: "tasks" }),
        set: (value, setOptions) => $.state.set({ plugin: "oh-my-claudeagent", key: "tasks" }, value, setOptions),
      },
      runs: {
        get: () => $.state.get({ plugin: "oh-my-claudeagent", key: "runs" }),
        set: (value, setOptions) =>
          $.state.set({ plugin: "oh-my-claudeagent", key: "runs" }, value, { ...setOptions, lasts: "transcript" }),
      },
      ledger: {
        get: () => $.state.get({ plugin: "oh-my-claudeagent", key: "ledger" }),
        set: (value, setOptions) => $.state.set({ plugin: "oh-my-claudeagent", key: "ledger" }, value, setOptions),
      },
      stats: {
        get: () => $.state.get({ plugin: "oh-my-claudeagent", key: "stats" }),
        set: (value, setOptions) => $.state.set({ plugin: "oh-my-claudeagent", key: "stats" }, value, setOptions),
      },
      costSample: {
        get: () => $.state.get({ plugin: "oh-my-claudeagent", key: "costSample" }),
        set: (value, setOptions) =>
          $.state.set({ plugin: "oh-my-claudeagent", key: "costSample" }, value, setOptions),
      },
      notices: {
        get: () => $.state.get({ plugin: "oh-my-claudeagent", key: "notices" }),
        set: (value, setOptions) =>
          $.state.set({ plugin: "oh-my-claudeagent", key: "notices" }, value, { ...setOptions, lasts: "transcript" }),
      },
      turns: {
        get: () => $.state.get({ plugin: "oh-my-claudeagent", key: "turns" }),
        set: (value, setOptions) => $.state.set({ plugin: "oh-my-claudeagent", key: "turns" }, value, setOptions),
      },
      doctor: {
        get: () => $.state.get({ plugin: "oh-my-claudeagent", key: "doctor" }),
        set: (value, setOptions) => $.state.set({ plugin: "oh-my-claudeagent", key: "doctor" }, value, setOptions),
      },
      agentPage: {
        get: () => $.state.get({ plugin: "oh-my-claudeagent", key: "agentPage" }),
        set: (value, setOptions) => $.state.set({ plugin: "oh-my-claudeagent", key: "agentPage" }, value, setOptions),
      },
      pages: {
        get: () => $.state.get({ plugin: "oh-my-claudeagent", key: "pages" }),
        set: (value, setOptions) =>
          $.state.set({ plugin: "oh-my-claudeagent", key: "pages" }, value, { ...setOptions, lasts: "transcript" }),
      },
    },
    engine: {
      servers: () => $.state.get({ plugin: "engine", key: "servers" }),
      focus: () => $.state.get({ plugin: "engine", key: "focus" }),
      cellPixels: () => $.state.get({ plugin: "engine", key: "cellPixels" }),
    },
  };
}

export function readOptions(options: PluginOptions): Options {
  return {
    showBand: options["showBand"] !== false,
    enableKeywordTriggers: options["enableKeywordTriggers"] === true,
    statusLine: options["statuslineMode"] !== "off",
  };
}

const guardFailed = (reason: string): EventResult<"tool.check"> => ({
  decision: "deny",
  reason: `OMCA's Bash guard failed, so the command was refused: ${reason}`,
});

const SESSION_LOAD = featuresFor("session.load", { taskTools, modMarker, taskList, band });

/** The `session.load` hook, apart so a test can run it on a stand-in host: the test kit cannot raise the event, whose `{ id }` is core's alone. */
export const loadSession = (host: Host, e: Input<"session.load">, next: (e: Input<"session.load">) => Promise<EventResult<"session.load">>) =>
  dispatch(host, "session.load", SESSION_LOAD, e, next);

export const register: Register = (on, pluginOptions) => {
  const options = readOptions(pluginOptions);
  const bash = featuresFor("tool.check", { bashGuard });
  const toolCall = featuresFor("tool.call", { agentsTracker, reportReceipts });
  const agentReport = featuresFor("agent.report", { reportReceipts });
  const taskCall = featuresFor("tool.call", { taskList, metrics, taskRows });
  const sendCall = featuresFor("tool.call", { briefRows });
  const sessionStart = featuresFor("session.start", { taskTools, refusalRecovery, pane, modMarker, band, serverCheck, keywordPaint, taskList, statusLine, agentsTracker });
  const promptSubmit = featuresFor("prompt.submit", { refusalRecovery, keywordPaint, modMarker });
  const turnStart = featuresFor("turn.start", { refusalRecovery, footer, modMarker, serverCheck, taskRows });
  const engineServers = featuresFor("state.set engine.servers", { serverCheck });
  const turnStep = featuresFor("turn.step", { metrics, agentsTracker, briefRows, statusLine });
  const turnComplete = featuresFor("turn.complete", { agentsTracker, agentRows, metrics, pane, footer, refusalRecovery, taskList, band, taskRows, notify, statusLine });
  const agentSpawn = featuresFor("agent.spawn", { agentsTracker, metrics, briefRows, notify });
  const promptEdit = featuresFor("prompt.edit", { band, refusalRecovery, keywordPaint });
  const promptChange = featuresFor("prompt.change", { band, keywordPaint });
  const promptAutocomplete = featuresFor("prompt.autocomplete", { completion });
  const paneClose = featuresFor("ui.close", { pane });
  const paneFocus = featuresFor("ui.focus", { pane });
  const paneScroll = featuresFor("ui.scroll", { pane });
  const omca = featuresFor("command.run", { router });
  const taskCommand = featuresFor("command.run", { taskList });
  const bandRender = featuresFor("ui.render AbovePrompt", { band });
  const paneRender = featuresFor("ui.render Pane", { pane });
  const turnRender = featuresFor("ui.render TurnDuration", { footer });
  const noticeRender = featuresFor("ui.render UserMessage", { agentRows, briefRows });
  const launchRender = featuresFor("ui.render ToolUse", { agentRows });
  const resultRender = featuresFor("ui.render ToolResult", { blockerRows });
  const groupRender = featuresFor("ui.render ToolGroup", { groupRows });
  const agentRowRender = featuresFor("ui.render AgentRow", { agentLive });
  const taskRowRender = featuresFor("ui.render taskrow", { taskRows });
  const statusLineRender = featuresFor("ui.render StatusLine", { statusLine });
  const sessionState = featuresFor("session.state", { pane });
  const focusSet = featuresFor("state.set engine.focus", { pane });

  on("tool.check", { tool: /^(?:Bash$|PowerShell$|Monitor$|mcp__)/ }, ($, e, next) =>
    dispatch(bindHost($, options), "tool.check", bash, e, next, guardFailed),
  ).catch((_$, _e, next) => guardFailed(next.error.message ?? next.error.kind));
  on("tool.call", { agentId: /./ }, ($, e, next) => dispatch(bindHost($, options), "tool.call", toolCall, e, next)).catch((_$, e, next) => {
    forgetCall(e.tool_use_id);
    return next(e);
  });
  on("tool.call", { tool: /^Task(?:Create|Update)$/ }, ($, e, next) => dispatch(bindHost($, options), "tool.call", taskCall, e, next)).catch((_$, e, next) => next(e));
  on("tool.call", { tool: /^SendMessage$/ }, ($, e, next) => dispatch(bindHost($, options), "tool.call", sendCall, e, next)).catch((_$, e, next) => next(e));
  on("session.start", ($, e, next) => dispatch(bindHost($, options), "session.start", sessionStart, e, next));
  on("session.load", ($, e, next) => loadSession(bindHost($, options), e, next));
  on("prompt.submit", ($, e, next) => dispatch(bindHost($, options), "prompt.submit", promptSubmit, e, next));
  on("turn.start", ($, e, next) => dispatch(bindHost($, options), "turn.start", turnStart, e, next));
  on("state.set", { plugin: "engine", key: "servers" }, ($, e, next) =>
    dispatch(bindHost($, options), "state.set engine.servers", engineServers, e, next),
  ).catch((_$, e, next) => next(e));
  on("turn.step", async function* ($, e, next) {
    return yield* dispatchStream(bindHost($, options), "turn.step", turnStep, e, next);
  });
  on("turn.complete", ($, e, next) => dispatch(bindHost($, options), "turn.complete", turnComplete, e, next));
  on("agent.spawn", ($, e, next) => dispatch(bindHost($, options), "agent.spawn", agentSpawn, e, next)).catch((_$, e, next) => next(e));
  on("agent.report", ($, e, next) => dispatch(bindHost($, options), "agent.report", agentReport, e, next));
  on("prompt.edit", ($, e, next) => dispatch(bindHost($, options), "prompt.edit", promptEdit, e, next));
  on("prompt.change", ($, e, next) => dispatch(bindHost($, options), "prompt.change", promptChange, e, next));
  on("prompt.autocomplete", { text: /^\s*\/omca\s/ }, ($, e, next) => dispatch(bindHost($, options), "prompt.autocomplete", promptAutocomplete, e, next));
  on("ui.close", ($, e, next) => dispatch(bindHost($, options), "ui.close", paneClose, e, next)).catch((_$, e, next) => next(e));
  on("ui.focus", ($, e, next) => dispatch(bindHost($, options), "ui.focus", paneFocus, e, next)).catch((_$, e, next) => next(e));
  on("ui.scroll", { component: "Pane" }, ($, e, next) =>
    dispatch(bindHost($, options), "ui.scroll", paneScroll, e, next),
  ).catch((_$, e, next) => next(e));
  on("command.run", { command: "omca" }, ($, e, next) =>
    dispatch(bindHost($, options), "command.run omca", omca, e, next),
  ).catch((_$, e, next) => next(e));
  on("command.run", { command: TASK_COMMAND }, ($, e, next) =>
    dispatch(bindHost($, options), "command.run", taskCommand, e, next),
  ).catch((_$, e, next) => next(e));
  on("ui.render", { component: "AbovePrompt" }, ($, e, next) =>
    dispatch(bindHost($, options), "ui.render AbovePrompt", bandRender, e, next),
  );
  on("ui.render", { component: "Pane" }, ($, e, next) =>
    dispatch(bindHost($, options), "ui.render Pane", paneRender, e, next),
  );
  on("ui.render", { component: "TurnDuration" }, ($, e, next) =>
    dispatch(bindHost($, options), "ui.render TurnDuration", turnRender, e, next),
  );
  on("ui.render", { component: "UserMessage", props: { origin: { kind: /^(?:coordinator|task-notification)$/ } } }, ($, e, next) =>
    dispatch(bindHost($, options), "ui.render UserMessage", noticeRender, e, next),
  );
  on("ui.render", { component: "ToolUse", props: { tool: "Agent" } }, ($, e, next) =>
    dispatch(bindHost($, options), "ui.render ToolUse", launchRender, e, next),
  );
  on("ui.render", { component: "ToolResult", props: { tool: /^(?:Bash|PowerShell|Monitor|TaskUpdate|Write|Edit)$/ } }, ($, e, next) =>
    dispatch(bindHost($, options), "ui.render ToolResult", resultRender, e, next),
  );
  on("ui.render", { component: "ToolGroup" }, ($, e, next) =>
    dispatch(bindHost($, options), "ui.render ToolGroup", groupRender, e, next),
  );
  on("ui.render", { plugin: "oh-my-claudeagent", component: "taskrow" }, ($, e, next) =>
    dispatch(bindHost($, options), "ui.render taskrow", taskRowRender, e, next),
  );
  on("ui.render", { component: "AgentRow" }, ($, e, next) =>
    dispatch(bindHost($, options), "ui.render AgentRow", agentRowRender, e, next),
  ).catch((_$, e, next) => next(e));
  on("ui.render", { component: "StatusLine" }, ($, e, next) =>
    dispatch(bindHost($, options), "ui.render StatusLine", statusLineRender, e, next),
  );
  on("session.state", ($, e, next) => dispatch(bindHost($, options), "session.state", sessionState, e, next));
  on("state.set", { plugin: "engine", key: "focus" }, ($, e, next) =>
    dispatch(bindHost($, options), "state.set engine.focus", focusSet, e, next),
  ).catch((_$, e, next) => next(e));
  // A kept value comes back from the transcript file, which anyone can edit, ahead of `session.start`:
  // no kill switch or resolved session guards this check.
  on("state.set", { plugin: "oh-my-claudeagent", key: /^(?:notices|pages|agents|lanes|runs)$/ }, async ($, e, next) => {
    if (next.origin.plugin === $.plugin.name) return next(e);
    if (!isKeptShape(e.key, e.value)) return { deny: `OMCA dropped a kept ${e.key} value that does not have its shape` };
    const written = await next(e);
    const host = bindHost($, options);
    await keepLive(host, e.key, e.previous).catch((error: unknown) => host.log(`agentsTracker keepLive failed: ${reason(error)}`));
    if (e.key === "agents") {
      await settle(host).catch((error: unknown) => host.log(`agentsTracker settle failed: ${reason(error)}`));
    }
    return written;
  }).catch((_$, e, next) => (next.called ? next(e) : { deny: `OMCA dropped a kept ${e.key} value after its check failed` }));
};
