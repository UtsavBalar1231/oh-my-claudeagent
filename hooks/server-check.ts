import { BUN_FLOOR } from "../src/core/doctor-checks.ts";
import type { Features } from "./dispatch.ts";
import { type EngineServers, type Host, reason } from "./host.ts";

const SERVER = "omca";
const BUN_TIMEOUT_MS = 10_000;

async function hasBun(host: Host): Promise<boolean> {
  try {
    return (await host.process.run(["bun", "--version"], { timeoutMs: BUN_TIMEOUT_MS })).exitCode === 0;
  } catch {
    return false;
  }
}

const OFF = "its tools, guidance and stop gates are off for this session";

// The transcript line says why and how to fix it once, and scrolls away; the status line says the
// server is still off until a later ask finds it connected.
let isPinned = false;
let isAsking = false;
// The name /mcp lists the omca server under, as the latest connected answer reported it.
let omcaName: string | undefined;

async function warn(host: Host, message: string): Promise<void> {
  if (isPinned) return;
  isPinned = true;
  const bun = await hasBun(host);
  // The server can connect while bun answers, and that clears the pin.
  if (!isPinned) return;
  host.ui.say(
    bun
      ? `the omca server is not connected (${message}), so ${OFF}. Run /mcp to see why.`
      : `bun is not on PATH, so the omca server did not start and ${OFF}. Install bun ${BUN_FLOOR} or later and restart Claude Code. In Claude Desktop or VS Code, put bun's folder (usually ~/.bun/bin) on the PATH the app starts with.`,
  );
  host.ui.status(bun ? "server not connected, stop gates are off. Run /mcp" : "bun is not on PATH, so the server and stop gates are off");
}

// A connected answer names the server as /mcp lists it, and clears a pinned warning.
function connected(host: Host, name: string): void {
  omcaName = name;
  if (isPinned) host.ui.status(undefined);
  isPinned = false;
}

// A hanging server holds this ask for its whole connect timeout with the prompt usable, so it counts
// as the one ask a turn's start must not add to: both would answer together and warn twice.
async function announceMissingServer(host: Host): Promise<undefined> {
  isAsking = true;
  try {
    const server = await host.mcp.connect(SERVER);
    omcaName = server.isConnected ? server.server : undefined;
    if (server.isConnected) {
      isPinned = false;
      host.ui.status(undefined);
      return undefined;
    }
    await warn(host, server.message);
    return undefined;
  } finally {
    isAsking = false;
  }
}

// The answer is the session's state: a failed server stays failed until /mcp reconnects it. Asked from a timer, one at a time: a
// server that hangs while it connects must not hold up a turn.
function ask(host: Host): void {
  isAsking = true;
  host.clock.after(0, async () => {
    try {
      const server = await host.mcp.connect(SERVER);
      if (server.isConnected) {
        connected(host, server.server);
      } else {
        await warn(host, server.message);
      }
    } catch (error) {
      host.log(`server-check: asking again failed: ${reason(error)}`);
    } finally {
      isAsking = false;
    }
  });
}

type ServersSet = { value: EngineServers };

const entryOf = (host: Host, servers: EngineServers) => servers?.find((candidate) => candidate.name === (omcaName ?? `plugin:${host.plugin.name}:omca`));

// A failed launch connect carries no name, so a session that runs the server under another name
// leaves a pinned warning with no entry to match. One `mcp.connect`, which never dials, answers with
// the name the session runs it under, and a connected answer clears the warning.
async function learnName(host: Host): Promise<undefined> {
  if (!isPinned || isAsking) return undefined;
  isAsking = true;
  try {
    const server = await host.mcp.connect(SERVER);
    if (server.isConnected) connected(host, server.server);
  } finally {
    isAsking = false;
  }
  return undefined;
}

// The `state.set` hook hears the server transitions the engine reports. A failed one is explained
// from one `mcp.connect`, which never dials it; it shares `isAsking` with the asks above, so one
// answer warns.
export async function followServers(host: Host, e: ServersSet): Promise<undefined> {
  const entry = entryOf(host, e.value);
  if (entry === undefined) return learnName(host);
  if (entry.state === "pending") return undefined;
  if (entry.state === "connected") {
    if (isPinned) host.ui.status(undefined);
    isPinned = false;
    return undefined;
  }
  if (isPinned || isAsking) return undefined;
  isAsking = true;
  try {
    const server = await host.mcp.connect(SERVER);
    if (server.isConnected) omcaName = server.server;
    else await warn(host, server.message);
  } finally {
    isAsking = false;
  }
  return undefined;
}

// A main turn asks where the host serves no `servers` value, and where the value and the pinned line
// disagree: a connect the engine refused left a failed server unsaid, or one runs under another name.
async function needsAsk(host: Host): Promise<boolean> {
  try {
    const { value } = await host.engine.servers();
    if (value === undefined) return true;
    const entry = entryOf(host, value);
    if (entry === undefined) return isPinned;
    return entry.state !== "pending" && (entry.state === "connected") === isPinned;
  } catch {
    return true;
  }
}

export const serverCheck: Features = {
  "session.start": { post: announceMissingServer },
  "turn.start": {
    async pre(host, e) {
      if (e.agentId === undefined && (await needsAsk(host)) && !isAsking) ask(host);
      return undefined;
    },
  },
  "state.set engine.servers": { post: followServers },
};
