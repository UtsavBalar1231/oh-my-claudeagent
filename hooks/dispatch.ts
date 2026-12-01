import type { Args, EventResult, Frozen, PluginRenderInput, PluginState, RenderElement, RenderInput } from "claude-code";
import { type EngineServers, type Host, reason } from "./host.ts";

// `Args<"state.set">` covers OMCA's own atoms; the engine's `servers` value is spelled out here.
type EngineServersSet = { plugin: "engine"; key: "servers"; value: EngineServers; previous: EngineServers | undefined; ifVersion?: number; lasts?: "transcript" };

// The engine's own values arrive through `state.set`; `Args<...>` covers OMCA's own atoms only.
type EngineFocus = PluginState["engine"]["focus"];
type EngineFocusSet = {
  plugin: "engine";
  key: "focus";
  id?: undefined;
  value: EngineFocus;
  previous: EngineFocus | undefined;
  ifVersion?: number;
  lasts?: "transcript";
};

type Sites = {
  "tool.check": [Args<"tool.check">, EventResult<"tool.check">];
  "tool.call": [Args<"tool.call">, EventResult<"tool.call">];
  "session.start": [Args<"session.start">, EventResult<"session.start">];
  "turn.start": [Args<"turn.start">, EventResult<"turn.start">];
  "turn.step": [Args<"turn.step">, EventResult<"turn.step">];
  "turn.complete": [Args<"turn.complete">, EventResult<"turn.complete">];
  "prompt.submit": [Args<"prompt.submit">, EventResult<"prompt.submit">];
  "agent.spawn": [Args<"agent.spawn">, EventResult<"agent.spawn">];
  "agent.report": [Args<"agent.report">, EventResult<"agent.report">];
  "prompt.edit": [Args<"prompt.edit">, EventResult<"prompt.edit">];
  "prompt.change": [Args<"prompt.change">, EventResult<"prompt.change">];
  "prompt.autocomplete": [Args<"prompt.autocomplete">, EventResult<"prompt.autocomplete">];
  "ui.close": [Args<"ui.close">, EventResult<"ui.close">];
  "ui.focus": [Args<"ui.focus">, EventResult<"ui.focus">];
  "ui.scroll": [Args<"ui.scroll">, EventResult<"ui.scroll">];
  "command.run": [Args<"command.run">, EventResult<"command.run">];
  "state.set engine.servers": [EngineServersSet, EventResult<"state.set">];
  "ui.render AbovePrompt": [RenderInput<"AbovePrompt">, RenderElement];
  "ui.render Pane": [RenderInput<"Pane">, RenderElement];
  "ui.render TurnDuration": [RenderInput<"TurnDuration">, RenderElement];
  "ui.render UserMessage": [RenderInput<"UserMessage">, RenderElement];
  "ui.render ToolUse": [RenderInput<"ToolUse">, RenderElement];
  "ui.render ToolResult": [RenderInput<"ToolResult">, RenderElement];
  "ui.render ToolGroup": [RenderInput<"ToolGroup">, RenderElement];
  "ui.render taskrow": [Extract<PluginRenderInput, { component: "taskrow" }>, RenderElement];
  "ui.render StatusLine": [RenderInput<"StatusLine">, RenderElement];
  "ui.render Placeholder": [RenderInput<"Placeholder">, RenderElement];
  "session.state": [Args<"session.state">, EventResult<"session.state">];
  "state.set focus": [EngineFocusSet, EventResult<"state.set">];
};

export type Site = keyof Sites;

type Awaitable<T> = T | Promise<T>;

export type Phase<E, A> = { event: E } | { answer: A };

export type Feature<E, R, A = R, H = Host> = {
  pre?: (host: H, e: E) => Awaitable<Phase<E, A> | undefined>;
  post?: (host: H, e: E, result: R) => Awaitable<A | undefined>;
};

type Logs = { log: (text: string) => void };

export type Input<S extends Site> = Frozen<Sites[S][0]>;

export type Features = {
  [S in Site]?: Feature<Input<S>, Sites[S][1], S extends "turn.step" ? never : Sites[S][1]>;
};

export type Entries<S extends Site> = readonly (readonly [string, NonNullable<Features[S]>])[];

export function featuresFor<S extends Site>(site: S, modules: Readonly<Record<string, Features>>): Entries<S> {
  return Object.entries(modules).flatMap(([name, module]) => {
    const feature = module[site];
    return feature === undefined ? [] : [[name, feature] as const];
  });
}

async function attempt<T>(host: Logs, where: string, call: () => Awaitable<T>): Promise<{ value: T } | { reason: string }> {
  try {
    return { value: await call() };
  } catch (error) {
    const failure = reason(error);
    host.log(`${where} failed: ${failure}`);
    return { reason: failure };
  }
}

export async function dispatch<H extends Logs, E, R>(
  host: H,
  where: string,
  features: readonly (readonly [string, Feature<E, R, R, H>])[],
  e: E,
  next: (e: E) => Promise<R>,
  failed?: (reason: string) => R,
): Promise<R> {
  const answers: R[] = [];
  let event = e;
  for (const [name, { pre }] of features) {
    if (pre === undefined) continue;
    const run = await attempt(host, `${name} pre ${where}`, () => pre(host, event));
    if (!("value" in run)) {
      if (failed !== undefined) answers.push(failed(run.reason));
    } else if (run.value !== undefined && "answer" in run.value) answers.push(run.value.answer);
    else if (run.value !== undefined) event = run.value.event;
  }
  const early = answers[0];
  if (early !== undefined) return early;
  const result = await next(event);
  for (const [name, { post }] of features) {
    if (post === undefined) continue;
    const run = await attempt(host, `${name} post ${where}`, () => post(host, event, result));
    if (!("value" in run)) {
      if (failed !== undefined) answers.push(failed(run.reason));
    } else if (run.value !== undefined) answers.push(run.value);
  }
  return answers[0] ?? result;
}

export async function* dispatchStream<H extends Logs, E, C, R>(
  host: H,
  where: string,
  features: readonly (readonly [string, Feature<E, R, never, H>])[],
  e: E,
  next: (e: E) => AsyncGenerator<C, R>,
): AsyncGenerator<C, R> {
  let event = e;
  for (const [name, { pre }] of features) {
    if (pre === undefined) continue;
    const run = await attempt(host, `${name} pre ${where}`, () => pre(host, event));
    if ("value" in run && run.value !== undefined && "event" in run.value) event = run.value.event;
  }
  const result = yield* next(event);
  for (const [name, { post }] of features) {
    if (post !== undefined) await attempt(host, `${name} post ${where}`, () => post(host, event, result));
  }
  return result;
}
