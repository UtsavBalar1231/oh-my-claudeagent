import { execFile } from "node:child_process";
import { branchOfPorcelainV2, parsePorcelainV2 } from "../../src/core/status-line.ts";

type Summary = {
  branch: string;
  changes: string;
  pr: string;
  nextPr: number;
  nextDiff: number;
  counts: ReturnType<typeof parsePorcelainV2>;
};

let cached: { root: string; at: number; head: string; summary: Summary } | undefined;

function probe(cwd: string, command: string, args: string[], accept: (output: string) => void) {
  execFile(command, args, {
    cwd, windowsHide: true, timeout: 3000, maxBuffer: 512 * 1024, encoding: "utf8",
    env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GIT_OPTIONAL_LOCKS: "0" },
  }, (error, output) => {
    if (!error) accept(output.trim());
  });
}

const bases = ["refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master",
  "refs/heads/main", "refs/heads/master"];

function changes(root: string, summary: Summary) {
  probe(root, "git", ["for-each-ref", "--format=%(refname)", ...bases], (refs) => {
    const candidates = refs.split(/\r?\n/);
    const base = bases.find((ref) => candidates.includes(ref));
    if (!base) return;
    probe(root, "git", ["diff", "--no-ext-diff", "--no-textconv", "--numstat", base + "...HEAD", "--"], (diff) => {
      let added = 0;
      let removed = 0;
      for (const line of diff.split("\n")) {
        const counts = /^(\d+)\t(\d+)\t/.exec(line);
        if (!counts) continue;
        added += Number(counts[1]);
        removed += Number(counts[2]);
      }
      summary.changes = added || removed ? "+" + added + " -" + removed : "No changes";
    });
  });
}

function pullRequest(root: string, summary: Summary) {
  probe(root, "gh", ["pr", "view", "--json", "number,state,headRefName"], (output) => {
    try {
      const pr = JSON.parse(output);
      if (pr.state === "OPEN" && pr.headRefName === summary.branch && Number.isSafeInteger(pr.number) && pr.number > 0) {
        summary.pr = "PR #" + pr.number;
      }
    } catch {
      // An unavailable PR leaves the field empty.
    }
  });
}

/** How long the footer waits for `git status` before it draws without it. */
export const statusLimit = { ms: 300 };

export function gitSummary(root: string, items: Set<string>) {
  const now = performance.now();
  if (cached?.root !== root || now - cached.at >= 5000) {
    let output = "";
    try {
      const result = Bun.spawnSync(["git", "--no-optional-locks", "-c", "core.fsmonitor=false", "status",
        "--porcelain=v2", "--branch", "--no-ahead-behind", "--ignore-submodules=all"], {
        cwd: root, timeout: statusLimit.ms, maxBuffer: 512 * 1024, stdin: "ignore", stderr: "ignore", windowsHide: true,
      });
      if (result.exitCode === 0) output = result.stdout.toString();
    } catch {
      // A workspace may have no Git installation.
    }
    const branch = branchOfPorcelainV2(output);
    const head = /^# branch\.oid (.+)$/m.exec(output)?.[1] ?? "";
    const summary = cached?.root === root && cached.head === head && cached.summary.branch === branch
      ? cached.summary : { branch, changes: "", pr: "", nextPr: 0, nextDiff: 0, counts: parsePorcelainV2("") };
    summary.counts = parsePorcelainV2(output);
    cached = { root, at: now, head, summary };
  }
  const { summary } = cached;
  if (summary.branch && items.has("branch-changes") && now >= summary.nextDiff) {
    summary.nextDiff = now + 30000;
    changes(root, summary);
  }
  if (summary.branch && !summary.branch.startsWith("(detached:") && items.has("pull-request-number") && now >= summary.nextPr) {
    summary.nextPr = now + 90000;
    summary.pr = "";
    pullRequest(root, summary);
  }
  return summary;
}
