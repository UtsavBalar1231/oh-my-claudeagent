import { isHookDisabled } from "../../src/core/kill-switch.ts";
import type { Handler } from "./registry.ts";
import { markerWrittenAt } from "./status-file.ts";

export const MOD_NOT_RUNNING =
  "The OMCA mod is not running in this session, so its Bash guard, band and pane are off. Run /plugin and check that it is listed under mods active. A Claude Code older than 2.1.336, an organization policy, a remote kill switch, or three worker crashes turn mods off.";

// The mod marks the session the client launched with at session.start and again ahead of each
// prompt; a marker from before this server started is an earlier launch's and does not count. Only
// that session is judged, the one the server's own environment names, so a process hears it once:
// a session that /clear or /resume swaps in runs under the same mod, or the same missing one.
export const handle: Handler = (_payload, { root, session }) => {
  if (session === undefined || session.isModChecked === true) return undefined;
  if (session.id !== process.env.CLAUDE_CODE_SESSION_ID) return undefined;
  session.isModChecked = true;
  if (isHookDisabled(process.env.OMCA_DISABLED_HOOKS, "mod-notice")) return undefined;
  if (markerWrittenAt(root, session.id) === undefined) return { systemMessage: MOD_NOT_RUNNING };
  return undefined;
};
