import { markerPath } from "../src/core/omca-paths.ts";
import type { Features } from "./dispatch.ts";
import { type Host, pluginVersion, writeAtomic } from "./host.ts";
import { hasTaskTools, ownList, readMarked } from "./task-tools.ts";

// An unreadable manifest costs the marker its version, not the marker itself.
async function writeMarker(host: Host): Promise<undefined> {
  const [root, sessionId, now, version, taskTools, taskList, own] = await Promise.all([
    host.session.root(),
    host.session.id(),
    host.clock.now(),
    pluginVersion(host),
    hasTaskTools(host),
    host.env.CLAUDE_CODE_TASK_LIST_ID(),
    ownList(host),
  ]);
  const path = markerPath(root, sessionId);
  if (path === undefined) {
    host.log(`mod-marker: the session id ${JSON.stringify(sessionId)} cannot name a file`);
    return undefined;
  }
  // A session on a list someone set keeps the own list it had, so a later resume finds it again.
  const ownTaskList = own ?? (await readMarked(host, root, sessionId))?.own ?? null;
  const marker = { written_at: now, version, options: host.options, task_tools: taskTools, task_list: taskList ?? null, own_task_list: ownTaskList };
  await writeAtomic(host, path, `${JSON.stringify(marker)}\n`);
  return undefined;
}

// A swapped-in session is marked at once, and every prompt marks the session ahead of the server's
// prompt hook, which reads the session's list there and trusts no marker older than its own start.
export const modMarker: Features = {
  "session.start": { post: writeMarker },
  "session.load": { post: writeMarker },
  "prompt.submit": { pre: writeMarker },
  "turn.start": { pre: (host, e) => (e.agentId === undefined ? writeMarker(host) : undefined) },
};
