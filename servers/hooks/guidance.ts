import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pluginRoot } from "../plugin-root.ts";
import type { Handler } from "./registry.ts";
import type { Session } from "./session-state.ts";
import { type OpenRun, statusPath, takenRun } from "./status-file.ts";

let template: string | undefined;

export function guidanceTemplate(): string {
  template ??= readFileSync(join(pluginRoot(), "templates", "claudemd.md"), "utf8");
  return template;
}

export const activeRunLine = ({ name, open, next }: OpenRun): string => `[ACTIVE RUN] ${name}: ${open.length} open, next #${next.id} ${next.subject}`;

const runContext = (run: OpenRun): string =>
  [
    activeRunLine(run),
    `[NOTEPAD] Record discoveries, decisions and blockers with notepad_write('${run.name}', section, content); the sections are learnings, issues, decisions and problems.`,
  ].join("\n");

const contextFor = (sessionId: string, run: OpenRun | undefined): string =>
  [guidanceTemplate(), `Session ${sessionId}`, ...(run === undefined ? [] : [runContext(run)])].join("\n");

/** The template, then the session's id and the open run it took on when there is a session to name. */
export function guidanceContext(root: string, session: Session | undefined): string {
  return session === undefined ? guidanceTemplate() : contextFor(session.id, takenRun(root, session));
}

// `claude --resume` keeps the session id but starts a new server, whose first hook call for the
// session finds the status file an earlier process wrote. This process has stamped the session
// once any dispatch for it finished (after /clear, the SessionStart call does), and the stamp
// runs after the handlers, so the guidance's first look still sees only an earlier process's file.
const isResumed = (root: string, session: Session): boolean =>
  session.stampedAt === undefined && existsSync(statusPath(root, session.id));

export const handle: Handler = (payload, { root, now, session }) => {
  if (session === undefined) return;
  session.promptAt = now;
  const isHeldBack = session.isGuided || isResumed(root, session);
  session.isGuided = true;
  if (isHeldBack) return;
  return { hookSpecificOutput: { hookEventName: payload.event, additionalContext: guidanceContext(root, session) } };
};
