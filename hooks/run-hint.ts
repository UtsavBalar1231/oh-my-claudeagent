import { isHookDisabled } from "../src/core/kill-switch.ts";
import { runSummary } from "../src/core/run-line.ts";
import { fitEnd, glyphs } from "../src/core/ui-kit.ts";
import type { Features } from "./dispatch.ts";
import { resolvedSession } from "./host.ts";

const MAX_NAME_CELLS = 40;

export const runHint: Features = {
  "ui.render Placeholder": {
    pre: async (host, e) => {
      // The atom is read before the kill switch: until `session.start` resolves the session every hook reads as disabled, and a render that returned first would never subscribe to the atom.
      const { value } = await host.state.tasks.get();
      const { glyphTier, disabledHooks } = resolvedSession();
      if (value === undefined || isHookDisabled(disabledHooks, "run-hint")) return undefined;
      const run = runSummary(value.tasks);
      if (run === undefined || !run.isOpen) return undefined;
      const open = run.total - run.done - run.blocked.length;
      const name = fitEnd(run.name, MAX_NAME_CELLS, glyphs(glyphTier).ellipsis);
      return { event: { ...e, props: { ...e.props, text: `/oh-my-claudeagent:start-work continues ${name} (${open} open)` } } };
    },
  },
};
