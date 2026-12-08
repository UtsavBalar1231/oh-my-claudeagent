import type { CommandRunResult } from "claude-code";
import type { Features, Input } from "./dispatch.ts";
import type { Host } from "./host.ts";
import * as pane from "./pane.ts";
import * as doctor from "./tabs/doctor.ts";
import * as stats from "./tabs/stats.ts";

export type Subcommand = (
  host: Host,
  e: Input<"command.run">,
  args: string,
  isFull: boolean,
) => CommandRunResult | undefined | Promise<CommandRunResult | undefined>;

export const USAGE = "Usage: /omca [full] [stats|doctor]";

const SUBCOMMANDS = new Map<string, Subcommand>([
  ["", pane.command],
  ["stats", stats.command],
  ["doctor", doctor.command],
]);

export function split(args: string): { name: string; rest: string } {
  const match = /^(\S*)\s*(.*)$/s.exec(args.trim());
  return { name: match?.[1] ?? "", rest: match?.[2] ?? "" };
}

/** `full` leads the arguments or ends them, so `/omca full stats` and `/omca stats full` ask alike. */
export function takeFull(args: string): { isFull: boolean; name: string; rest: string } {
  const first = split(args);
  if (first.name === "full") return { isFull: true, ...split(first.rest) };
  return first.rest === "full" ? { isFull: true, name: first.name, rest: "" } : { isFull: false, ...first };
}

export const router: Features = {
  "command.run": {
    async pre(host, e) {
      const { isFull, name, rest } = takeFull(e.args);
      const subcommand = SUBCOMMANDS.get(name);
      if (subcommand === undefined) return { answer: { text: `Unknown /omca subcommand "${name}". ${USAGE}` } };
      const answer = await subcommand(host, e, rest, isFull);
      return answer === undefined ? undefined : { answer };
    },
  },
};
