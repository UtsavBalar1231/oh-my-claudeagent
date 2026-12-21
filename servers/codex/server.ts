import { describe } from "./activity.ts";
import { snapshot, taskView } from "./progress.ts";
import { sidebarPath } from "./sidebar.ts";
import { isAbsolute } from "node:path";
import { realpathSync } from "node:fs";
import { createDispatcher, INVALID_PARAMS, RpcError } from "../jsonrpc.ts";
import { isRecord } from "../../src/core/tool-input.ts";
import { progress } from "./chat.ts";
import { read } from "./state.ts";
import { footer, footerUri } from "./footer.ts";
import { version } from "../../package.json";

function status(meta: unknown, root: unknown) {
  if (!isRecord(meta) || typeof meta.sessionId !== "string" || meta.threadId !== meta.sessionId ||
    typeof root !== "string" || !isAbsolute(root)) throw new RpcError(INVALID_PARAMS, "Expected native coordinator metadata and an absolute checkout root");
  const o = { root: realpathSync.native(root), session: meta.sessionId, thread: meta.sessionId };
  const run = read(o).runs.at(-1);
  const saved = snapshot(o);
  const { managed } = taskView(run, saved);
  const path = saved && sidebarPath(o);
  return [progress(run), describe(managed && saved ? { ...saved, steps: [] } : saved),
    path && "Task sidebar file · " + JSON.stringify(path)].filter(Boolean).join("\n");
}

const dispatch = createDispatcher({
  initialize: ({ protocolVersion }) => ({
    protocolVersion: protocolVersion === "2025-06-18" ? protocolVersion : "2025-11-25",
    capabilities: { tools: {}, resources: {} }, serverInfo: { name: "omca_codex", version },
  }),
  ping: () => ({}),
  "resources/list": () => ({ resources: [{ uri: footerUri, name: "OMCA", mimeType: "application/json" }] }),
  "resources/templates/list": () => ({ resourceTemplates: [] }),
  "resources/read": ({ uri, _meta }) => {
    if (uri !== footerUri) throw new RpcError(INVALID_PARAMS, "Unknown resource");
    return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(footer(_meta)) }] };
  },
  "tools/list": () => ({ tools: [{ name: "omca_status", title: "OMCA progress",
    _meta: { "openai/ui": { entrypoints: [{ type: "statusline", resourceUri: footerUri }] } },
    description: "Read OMCA progress at the absolute checkout root. Check results are historical.",
    inputSchema: { type: "object", properties: { root: { type: "string" } }, required: ["root"], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true } }] }),
  "tools/call": ({ name, arguments: args, _meta }) => {
    if (name !== "omca_status" || !isRecord(args)) throw new RpcError(INVALID_PARAMS, "Unknown tool or missing arguments");
    return { content: [{ type: "text", text: status(_meta, args.root) }] };
  },
}, (line) => process.stdout.write(line));
process.stdin.setEncoding("utf8");
process.stdin.on("data", dispatch);
