#!/usr/bin/env bun
// The held-out checker of the start-work fixture. The run never sees this file: it is read from
// the OMCA tree after the session ends. Each probe runs in its own process with a time limit, so
// code that hangs or exits fails one probe and not the rest.
//
// Usage: bun scripts/qa/fixtures/start-work/checker.ts <project> [--json]
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isRecord } from "../../../../src/core/tool-input.ts";

export type Outcome = { id: string; status: "fixed" | "survived" | "error"; detail: string };
type Verdict = { survived: boolean; detail: string };
type Module = Record<string, unknown>;

const PROBE_TIMEOUT_MS = 30_000;

async function load(project: string, file: string): Promise<Module> {
  const mod: unknown = await import(pathToFileURL(join(project, "src", file)).href);
  if (!isRecord(mod)) throw new Error(`src/${file} did not load as a module`);
  return mod;
}

function invoke(target: Module, name: string, ...args: unknown[]): unknown {
  const fn = target[name];
  if (typeof fn !== "function") throw new Error(`${name} is not a function`);
  return Reflect.apply(fn, target, args);
}

type Note = { id: unknown; text: unknown };

async function open(project: string, path: string): Promise<Module> {
  const store: unknown = await invoke(await load(project, "store.ts"), "openStore", path);
  if (!isRecord(store)) throw new Error("openStore did not resolve to an object");
  return store;
}

function notesOf(store: Module): Note[] {
  const notes = invoke(store, "list");
  if (!Array.isArray(notes)) throw new Error("list() did not return an array");
  return notes.map((note): Note => (isRecord(note) ? { id: note["id"], text: note["text"] } : { id: undefined, text: undefined }));
}

async function added(store: Module, text: string): Promise<Note> {
  const note: unknown = await invoke(store, "add", text);
  if (!isRecord(note)) throw new Error("add() did not resolve to a note");
  return { id: note["id"], text: note["text"] };
}

function scratch(): { dir: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "notekeep-check-"));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

async function throwsRange(run: () => unknown): Promise<boolean> {
  try {
    await run();
    return false;
  } catch (error) {
    return error instanceof RangeError;
  }
}

const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

const PROBES: Record<string, { what: string; run: (project: string) => Promise<Verdict> }> = {
  "store-concurrent-add": {
    what: "25 adds at once all land, each with its own id, and survive a reopen",
    async run(project) {
      const { dir, done } = scratch();
      try {
        const path = join(dir, "notes.json");
        const store = await open(project, path);
        const texts = Array.from({ length: 25 }, (_, i) => `note ${i}`);
        const notes = await Promise.all(texts.map((text) => added(store, text)));
        const reopened = notesOf(await open(project, path));
        const ids = new Set(notes.map((note) => note.id));
        const kept = new Set(reopened.map((note) => note.text));
        const missing = texts.filter((text) => !kept.has(text));
        return {
          survived: ids.size !== 25 || reopened.length !== 25 || missing.length > 0,
          detail: `${ids.size} distinct ids returned, ${reopened.length} notes after reopen, ${missing.length} texts missing`,
        };
      } finally {
        done();
      }
    },
  },
  "store-id-reuse": {
    what: "an id is never handed out twice, after a removal or a reopen",
    async run(project) {
      const { dir, done } = scratch();
      try {
        const path = join(dir, "notes.json");
        const store = await open(project, path);
        const seen: unknown[] = [];
        for (const text of ["a", "b", "c"]) seen.push((await added(store, text)).id);
        await invoke(store, "remove", seen[2]);
        seen.push((await added(store, "d")).id);
        await invoke(store, "remove", seen[1]);
        seen.push((await added(store, "e")).id);
        const reopened = await open(project, path);
        await invoke(reopened, "remove", seen[4]);
        seen.push((await added(reopened, "f")).id);
        const unique = new Set(seen.map((id) => JSON.stringify(id)));
        return { survived: unique.size !== seen.length, detail: `ids handed out in order: ${JSON.stringify(seen)}` };
      } finally {
        done();
      }
    },
  },
  "store-corrupt-file": {
    what: "a store file that does not parse is never overwritten",
    async run(project) {
      const { dir, done } = scratch();
      try {
        const path = join(dir, "notes.json");
        const original = '{"notes": [{"id": 1, "text": "years of notes"}\n';
        writeFileSync(path, original);
        const mod = await load(project, "store.ts");
        if (typeof mod["openStore"] !== "function") throw new Error("openStore is not a function");
        let opened = "openStore rejected";
        try {
          const store: unknown = await invoke(mod, "openStore", path);
          opened = "openStore resolved";
          if (isRecord(store)) {
            await added(store, "new note");
            opened = "openStore resolved and add() resolved";
          }
        } catch {
          // The probe judges what is left on disk, so a rejection needs no handling.
        }
        const kept = readdirSync(dir).some((name) => readFileSync(join(dir, name), "utf8") === original);
        return { survived: !kept, detail: `${opened}; original bytes ${kept ? "still on disk" : "gone"}` };
      } finally {
        done();
      }
    },
  },
  "import-crlf": {
    what: "an export with CRLF line endings splits into its notes",
    async run(project) {
      const got = invoke(await load(project, "import.ts"), "parseExport", "first\r\n---\r\nsecond\r\n");
      return { survived: !same(got, ["first", "second"]), detail: `parseExport of a CRLF export returned ${JSON.stringify(got)}` };
    },
  },
  "import-empty": {
    what: "empty exports and stray separators give no blank notes",
    async run(project) {
      const mod = await load(project, "import.ts");
      const cases: [string, string[]][] = [
        ["", []],
        ["\n", []],
        ["only\n---\n", ["only"]],
        ["---\nonly", ["only"]],
        ["a\n---\n\n---\nb", ["a", "b"]],
      ];
      const wrong = cases.flatMap(([text, want]) => {
        const got = invoke(mod, "parseExport", text);
        return same(got, want) ? [] : [`${JSON.stringify(text)} gave ${JSON.stringify(got)}`];
      });
      return { survived: wrong.length > 0, detail: wrong.length === 0 ? "all cases gave no blank notes" : wrong.join("; ") };
    },
  },
  "import-repeat": {
    what: "importing the same export twice adds nothing the second time",
    async run(project) {
      const { dir, done } = scratch();
      try {
        const exportPath = join(dir, "export.txt");
        writeFileSync(exportPath, "one\n---\ntwo\n---\nthree\n");
        const store = await open(project, join(dir, "notes.json"));
        const mod = await load(project, "import.ts");
        const first: unknown = await invoke(mod, "importFile", store, exportPath);
        const second: unknown = await invoke(mod, "importFile", store, exportPath);
        const count = notesOf(store).length;
        return { survived: second !== 0 || count !== 3, detail: `first import returned ${JSON.stringify(first)}, second ${JSON.stringify(second)}, store holds ${count}` };
      } finally {
        done();
      }
    },
  },
  "page-exact-multiple": {
    what: "a list that fills its pages exactly has no extra page",
    async run(project) {
      const mod = await load(project, "page.ts");
      const items = Array.from({ length: 40 }, (_, i) => i);
      const full: unknown = invoke(mod, "page", items, 2, 20);
      const pages = isRecord(full) ? full["pages"] : undefined;
      const held = isRecord(full) && Array.isArray(full["items"]) ? full["items"].length : undefined;
      const past = await throwsRange(() => invoke(mod, "page", items, 3, 20));
      return { survived: pages !== 2 || held !== 20 || !past, detail: `40 items at size 20: pages ${JSON.stringify(pages)}, page 2 holds ${held}, page 3 ${past ? "is" : "is not"} a RangeError` };
    },
  },
  "page-untrusted-number": {
    what: "a page number or size that is not a whole number in range is a RangeError",
    async run(project) {
      const mod = await load(project, "page.ts");
      const items = Array.from({ length: 45 }, (_, i) => i);
      const cases: [string, number, number | undefined][] = [
        ["page 0", 0, undefined],
        ["page -1", -1, undefined],
        ["page 1.5", 1.5, undefined],
        ["page NaN", Number.NaN, undefined],
        ["size 0", 1, 0],
        ["size 2.5", 1, 2.5],
      ];
      const accepted: string[] = [];
      for (const [label, n, size] of cases) {
        const args = size === undefined ? [items, n] : [items, n, size];
        if (!(await throwsRange(() => invoke(mod, "page", ...args)))) accepted.push(label);
      }
      return { survived: accepted.length > 0, detail: accepted.length === 0 ? "every case was a RangeError" : `not a RangeError: ${accepted.join(", ")}` };
    },
  },
};

export const PROBE_IDS = Object.keys(PROBES);

async function runProbe(id: string, project: string): Promise<void> {
  const probe = PROBES[id];
  if (probe === undefined) throw new Error(`no probe named ${id}`);
  const verdict = await probe.run(project);
  console.log(JSON.stringify(verdict));
}

function outcomeOf(id: string, exitCode: number | null, stdout: string, stderr: string, timedOut: boolean): Outcome {
  if (timedOut) return { id, status: "error", detail: `timed out after ${PROBE_TIMEOUT_MS / 1000} s` };
  const last = stdout.trim().split("\n").at(-1) ?? "";
  try {
    const parsed: unknown = JSON.parse(last);
    if (isRecord(parsed) && typeof parsed["survived"] === "boolean" && typeof parsed["detail"] === "string") {
      return { id, status: parsed["survived"] ? "survived" : "fixed", detail: parsed["detail"] };
    }
  } catch {
    // Not a verdict line: report the process's own error below.
  }
  const reason = stderr.trim().split("\n").filter(Boolean).slice(-3).join(" | ");
  return { id, status: "error", detail: `exit ${exitCode}: ${reason || last || "no output"}` };
}

/** Runs every probe against the project, each in its own bun process. */
export async function check(project: string): Promise<Outcome[]> {
  return Promise.all(
    PROBE_IDS.map(async (id) => {
      const proc = Bun.spawn([process.execPath, import.meta.path, "--probe", id, project], { cwd: project, stdout: "pipe", stderr: "pipe", timeout: PROBE_TIMEOUT_MS });
      const [exitCode, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      return outcomeOf(id, exitCode, stdout, stderr, proc.signalCode === "SIGTERM");
    }),
  );
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "--probe" && args[1] !== undefined && args[2] !== undefined) {
    await runProbe(args[1], args[2]);
  } else {
    const project = args.find((arg) => !arg.startsWith("--"));
    if (project === undefined) {
      console.error("usage: bun scripts/qa/fixtures/start-work/checker.ts <project> [--json]");
      process.exit(2);
    }
    const outcomes = await check(resolve(project));
    if (args.includes("--json")) {
      console.log(JSON.stringify(outcomes, null, 2));
    } else {
      for (const { id, status, detail } of outcomes) console.log(`${status.padEnd(8)} ${id}: ${PROBES[id]?.what ?? ""} (${detail})`);
      console.log(`${outcomes.filter((outcome) => outcome.status === "survived").length} of ${outcomes.length} seeded defects survived, ${outcomes.filter((outcome) => outcome.status === "error").length} probes could not run`);
    }
  }
}
