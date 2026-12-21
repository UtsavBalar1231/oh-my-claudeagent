#!/usr/bin/env bun
// Cuts a release locally and never pushes: bumps the version in the manifests, commits it and tags
// the bump commit, packages the tag's tracked files (no package.json or bun.lock, so an install
// fetches no npm packages) as a commit on the orphan `plugin` branch, then stamps that packaged
// commit's SHA into marketplace.json in a child commit of the bump (a commit cannot contain its own
// SHA, and installs fetch the plugin tree at the stamped SHA). The packaged commit's tag is
// `plugin-v<version>`: release.yml runs on `v*.*.*`, whose `*` also matches dots and dashes, so a
// `v<version>-plugin` tag would start a release run on a tree with no package.json.
//
// Usage: bun scripts/release.ts <version>
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageTree } from "./package.ts";
import type { Run } from "./validate/core.ts";

const USAGE = "Usage: bun scripts/release.ts <version>";
export const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?(?:\+[0-9A-Za-z][0-9A-Za-z.-]*)?$/;
const PLUGIN = ".claude-plugin/plugin.json";
const MARKETPLACE = ".claude-plugin/marketplace.json";
const PACKAGE = "package.json";
const MANIFESTS = [PLUGIN, MARKETPLACE, PACKAGE];
const PLUGIN_BRANCH = "plugin";
const CODEX_BRANCH = "codex-plugin";
const CODEX_MARKET = ".agents/plugins/marketplace.json";
const CODEX_BUILD = "scripts/build-codex.ts";
const MAIN_BRANCH = "main";
export const PLUGIN_URL = "https://github.com/UtsavBalar1231/oh-my-claudeagent.git";

type Versioned = { version: string };
type MarketplacePlugin = Versioned & { source: Record<string, string> };
type Marketplace = { metadata: Versioned; plugins: [MarketplacePlugin, ...MarketplacePlugin[]] };

const spawnGit = (root: string, args: string[], env: Record<string, string> = {}) =>
  Bun.spawnSync(["git", ...args], { cwd: root, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });

function git(root: string, args: string[], env: Record<string, string> = {}): string {
  const run = spawnGit(root, args, env);
  if (run.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed:\n${run.stdout.toString()}${run.stderr.toString()}`.trimEnd());
  }
  return run.stdout.toString().trim();
}

const tipOf = (root: string, ref: string): string => git(root, ["for-each-ref", "--format=%(objectname)", ref]);

const isAncestor = (root: string, ancestor: string, descendant: string): boolean =>
  spawnGit(root, ["merge-base", "--is-ancestor", ancestor, descendant]).exitCode === 0;

function edit<T>(root: string, path: string, change: (json: T) => void): void {
  const file = join(root, path);
  const json = JSON.parse(readFileSync(file, "utf8")) as T;
  change(json);
  writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
}

function refuse(root: string, version: string): string | undefined {
  if (!SEMVER.test(version)) return `"${version}" is not a version such as 3.0.0 or 3.0.0-rc.1`;
  if (git(root, ["status", "--porcelain", "--untracked-files=no"]) !== "") {
    return "the working tree has uncommitted changes; commit or stash them first";
  }
  if (git(root, ["branch", "--show-current"]) !== MAIN_BRANCH) return `releases are cut from ${MAIN_BRANCH}; check it out first`;
  const originMain = tipOf(root, `refs/remotes/origin/${MAIN_BRANCH}`);
  if (originMain !== git(root, ["rev-parse", "HEAD"])) {
    return `${MAIN_BRANCH} is not even with origin/${MAIN_BRANCH}; fetch, then pull or push until they match`;
  }
  const remotePlugin = tipOf(root, `refs/remotes/origin/${PLUGIN_BRANCH}`);
  const localPlugin = pluginTip(root);
  if (remotePlugin !== "" && localPlugin !== "" && !isAncestor(root, remotePlugin, localPlugin)) {
    return `the local ${PLUGIN_BRANCH} branch does not contain origin/${PLUGIN_BRANCH}; run git branch -f ${PLUGIN_BRANCH} origin/${PLUGIN_BRANCH}`;
  }
  if (tipOf(root, "refs/heads/" + CODEX_BRANCH) && tipOf(root, "refs/remotes/origin/" + CODEX_BRANCH) &&
      !isAncestor(root, "origin/" + CODEX_BRANCH, CODEX_BRANCH)) return "Fetch and fast-forward the Codex package branch first";
  if (existsSync(join(root, CODEX_MARKET)) && !git(root, ["ls-files", "--", CODEX_MARKET])) return "Untracked Codex marketplace would be overwritten";
  const heading = `## [${version}]`;
  if (!readFileSync(join(root, "CHANGELOG.md"), "utf8").split(/\r?\n/).some((line) => line.startsWith(heading))) {
    return `CHANGELOG.md has no ${heading} entry; add one first`;
  }
  for (const tag of [`v${version}`, `plugin-v${version}`, `codex-plugin-v${version}`]) {
    if (git(root, ["tag", "--list", tag]) !== "") return `tag ${tag} already exists`;
  }
  return undefined;
}

const pluginTip = (root: string): string => tipOf(root, `refs/heads/${PLUGIN_BRANCH}`);

/** The packaged commit's parent: the local branch, or in a fresh clone the remote one, so the branch never restarts as an orphan. */
const pluginParent = (root: string): string => pluginTip(root) || tipOf(root, `refs/remotes/origin/${PLUGIN_BRANCH}`);

function commitPackaged(root: string, version: string, tag: string, branch = PLUGIN_BRANCH): string {
  const scratch = mkdtempSync(join(tmpdir(), "omca-release-"));
  const checkout = join(scratch, "checkout");
  let packaged = join(scratch, "packaged");
  try {
    git(root, ["worktree", "add", "--detach", checkout, tag]);
    try {
      if (branch === CODEX_BRANCH) {
        const build = Bun.spawnSync([process.execPath, CODEX_BUILD, packaged], { cwd: checkout, stderr: "pipe" });
        if (build.exitCode !== 0) throw new Error(build.stderr.toString());
        packaged = join(packaged, "plugins/oh-my-codex-agent");
        const manifest = JSON.parse(readFileSync(join(packaged, "plugin.json"), "utf8"));
        if (manifest.name !== "oh-my-codex-agent" || manifest.version !== version) throw new Error("Wrong Codex package identity");
      } else packageTree(checkout, packaged);
    } finally {
      git(root, ["worktree", "remove", "--force", checkout]);
    }
    const env = { GIT_DIR: git(root, ["rev-parse", "--absolute-git-dir"]), GIT_WORK_TREE: packaged, GIT_INDEX_FILE: join(scratch, "index") };
    git(packaged, ["add", "--force", "--all"], env);
    const parent = branch === PLUGIN_BRANCH ? pluginParent(root) :
      tipOf(root, "refs/heads/" + branch) || tipOf(root, "refs/remotes/origin/" + branch);
    const commit = git(packaged, ["commit-tree", git(packaged, ["write-tree"], env), ...(parent === "" ? [] : ["-p", parent]), "-m", `chore(release): package v${version}`], env);
    git(root, ["update-ref", `refs/heads/${branch}`, commit]);
    return commit;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function release(root: string, version: string): { bump: string; plugin: string; stamp: string; codex?: string } {
  const start = git(root, ["rev-parse", "HEAD"]);
  const previousPlugin = pluginTip(root);
  const previousCodex = tipOf(root, "refs/heads/" + CODEX_BRANCH);
  const native = Boolean(git(root, ["ls-files", "--", CODEX_BUILD]));
  const tracked = Boolean(git(root, ["ls-files", "--", CODEX_MARKET]));
  let codex: string | undefined;
  let wroteMarket = false;
  const tag = `v${version}`;
  const pluginTag = `plugin-${tag}`;
  try {
    edit<Versioned>(root, PLUGIN, (json) => {
      json.version = version;
    });
    edit<Marketplace>(root, MARKETPLACE, (json) => {
      json.metadata.version = version;
      json.plugins[0].version = version;
    });
    edit<Versioned>(root, PACKAGE, (json) => {
      json.version = version;
    });
    git(root, ["add", ...MANIFESTS]);
    git(root, ["commit", "-m", `chore(release): bump version to ${version}`]);
    const bump = git(root, ["rev-parse", "HEAD"]);
    git(root, ["tag", tag, bump]);

    const plugin = commitPackaged(root, version, tag);
    git(root, ["tag", pluginTag, plugin]);
    if (native) {
      codex = commitPackaged(root, version, tag, CODEX_BRANCH);
      git(root, ["tag", "codex-plugin-" + tag, codex]);
      mkdirSync(join(root, ".agents/plugins"), { recursive: true });
      const marketplace = { name: "omca", plugins: [{ name: "oh-my-codex-agent",
        source: { source: "url", url: PLUGIN_URL, ref: CODEX_BRANCH, sha: codex },
        policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category: "Productivity" }] };
      writeFileSync(join(root, CODEX_MARKET), JSON.stringify(marketplace, null, 2) + "\n", { flag: tracked ? "w" : "wx" });
      wroteMarket = true;
      git(root, ["add", "--", CODEX_MARKET]);
    }

    edit<Marketplace>(root, MARKETPLACE, (json) => {
      json.plugins[0].source = { source: "url", url: PLUGIN_URL, ref: PLUGIN_BRANCH, sha: plugin };
    });
    git(root, ["add", MARKETPLACE]);
    git(root, ["commit", "-m", `chore(release): stamp v${version} plugin SHA`]);
    const stamp = git(root, ["rev-parse", "HEAD"]);
    return { bump, plugin, stamp, ...(codex && { codex }) };
  } catch (error) {
    // The manifests were clean when the run began, so restoring only them loses nothing the run did not write.
    if (wroteMarket && !tracked) {
      git(root, ["reset", "--", CODEX_MARKET]);
      rmSync(join(root, CODEX_MARKET), { force: true });
    }
    if (tracked && wroteMarket) git(root, ["restore", `--source=${start}`, "--staged", "--worktree", "--", CODEX_MARKET]);
    if (codex) {
      const ref = "refs/heads/" + CODEX_BRANCH;
      git(root, previousCodex ? ["update-ref", ref, previousCodex, codex] : ["update-ref", "-d", ref, codex]);
      if (tipOf(root, "refs/tags/codex-plugin-" + tag) === codex) git(root, ["tag", "-d", "codex-plugin-" + tag]);
    }
    git(root, ["restore", `--source=${start}`, "--staged", "--worktree", "--", ...MANIFESTS]);
    git(root, ["reset", "--keep", start]);
    for (const name of [tag, pluginTag]) {
      if (git(root, ["tag", "--list", name]) !== "") git(root, ["tag", "-d", name]);
    }
    if (previousPlugin === "") git(root, ["update-ref", "-d", `refs/heads/${PLUGIN_BRANCH}`]);
    else git(root, ["update-ref", `refs/heads/${PLUGIN_BRANCH}`, previousPlugin]);
    throw new Error(`${error instanceof Error ? error.message : String(error)}\nrestored the tree to ${start}`);
  }
}

export function main(args: string[], root: string): Run {
  const [version, ...extra] = args;
  if (version === undefined || extra.length > 0) {
    const problem = version === undefined ? "Missing <version>" : `Unexpected argument: ${extra[0]}`;
    return { code: 1, stdout: "", stderr: `${problem}\n${USAGE}\n` };
  }
  try {
    const refusal = refuse(root, version);
    if (refusal !== undefined) return { code: 1, stdout: "", stderr: `ERROR: ${refusal}\n` };
    const { bump, plugin, stamp, codex } = release(root, version);
    const stdout = [
      `Bumped to ${version} at ${bump.slice(0, 7)}`,
      `Packaged v${version} as ${plugin.slice(0, 7)} on the ${PLUGIN_BRANCH} branch`,
      `Stamped ${plugin} in ${MARKETPLACE} at ${stamp.slice(0, 7)}`,
      `Tagged v${version} at ${bump.slice(0, 7)} and plugin-v${version} at ${plugin.slice(0, 7)}`,
      "",
      `Release ${version} is ready. Push all branches and tags together, so the stamped SHA never names a commit the remote lacks:`,
      `  git push --atomic origin ${MAIN_BRANCH} ${PLUGIN_BRANCH} v${version} plugin-v${version}${codex ? " codex-plugin codex-plugin-v" + version : ""}`,
      "",
    ].join("\n");
    return { code: 0, stdout, stderr: "" };
  } catch (error) {
    return { code: 1, stdout: "", stderr: `ERROR: ${error instanceof Error ? error.message : String(error)}\n` };
  }
}

if (import.meta.main) {
  const { code, stdout, stderr } = main(Bun.argv.slice(2), join(import.meta.dir, ".."));
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = code;
}
