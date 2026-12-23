import { displayWidth, glyphs, shortType } from "../src/core/ui-kit.ts";
import { agentLine } from "../src/core/agent-line.ts";
import { callsOf } from "./agents-tracker.ts";
import type { Features } from "./dispatch.ts";
import { isSpoken, resolvedSession } from "./host.ts";
import { lanesOf } from "./tabs/agents.ts";
import { kitOf, Line } from "./ui.ts";

const MAX_NAME = 14;
const UNMEASURED_COLUMNS = 80;

// Claude Code's own rows for the agents at work, under the prompt: the engine keeps the pointer, the keys
// and the order, and OMCA draws what stands after them. An agent OMCA did not see start keeps the engine's row.
export const agentLive: Features = {
  "ui.render AgentRow": {
    async pre(host, e) {
      if (e.surface !== "terminal") return undefined;
      const [lanes, now] = await Promise.all([lanesOf(host), host.clock.now()]);
      const lane = lanes.find((one) => one.id === e.props.id);
      if (lane === undefined) return undefined;
      const { glyphTier, home } = resolvedSession();
      const listed = lanes.filter((one) => e.props.rowIds.includes(one.id));
      const kit = kitOf(host.ui.resolve(e), e.surface);
      const pieces = agentLine({
        lane,
        calls: callsOf(lane.id, undefined),
        span: { from: Math.min(now, ...listed.map((one) => one.startedAt)), to: now },
        nameCells: Math.min(MAX_NAME, Math.max(...listed.map((one) => displayWidth(shortType(one.type))), displayWidth(shortType(lane.type)))),
        columns: e.props.columns ?? UNMEASURED_COLUMNS,
        g: glyphs(glyphTier),
        home,
        isSpoken: await isSpoken(host),
      });
      return { answer: Line(kit, pieces) };
    },
  },
};
