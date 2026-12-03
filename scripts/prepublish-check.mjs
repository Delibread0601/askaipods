#!/usr/bin/env node
// Publish guard: `node scripts/prepublish-check.mjs && npm publish`. Also wired
// as `prepublishOnly`, which npm skips where `ignore-scripts` is set, so the
// release workflow runs it explicitly. Refuses unless
// HEAD is the commit that the remote tag v<version> points at, every file
// npm would pack is byte-identical to that commit's copy, and no tracked file
// has been deleted.
//
// The tag is created by CI (the auto-tag job) only after the test matrix
// passed, and it can land on a later push than the one that bumped the
// version. npm versions cannot be replaced, and podlens.net pins the tag's
// SKILL.md by digest, so a package built from any other commit would ship
// under the same version number as different content.
//
// Reads the remote, like the auto-tag job does: a local tag proves nothing
// about what was released.
//
// Exit codes: 0 safe to publish; 1 blocked, or git could not be read.
//
// Not shipped: package.json `files` leaves scripts/ out of the npm package.

import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// The commit a tag points at, from `git ls-remote --tags origin <ref> <ref>^{}`
// output. An annotated tag lists its own object first and the commit on the
// `^{}` line; a lightweight tag lists the commit alone.
export function tagCommit(lsRemoteOutput, tag) {
  const ref = `refs/tags/${tag}`;
  let direct = null;
  let peeled = null;
  for (const line of lsRemoteOutput.split("\n")) {
    const [sha, name] = line.trim().split(/\s+/);
    if (name === `${ref}^{}`) peeled = sha;
    else if (name === ref) direct = sha;
  }
  return peeled ?? direct;
}

// `git ls-tree -r -z` output as a Map of path -> blob id.
export function treeBlobs(lsTreeOutput) {
  const blobs = new Map();
  for (const entry of lsTreeOutput.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab !== -1) blobs.set(entry.slice(tab + 1), entry.slice(0, tab).split(" ")[2]);
  }
  return blobs;
}

// The paths npm would pack, from `npm pack --dry-run --json`: an array with
// one entry through npm 11, an object keyed by package name from npm 12.
export function packedPaths(packJson) {
  const report = JSON.parse(packJson);
  const entry = Array.isArray(report) ? report[0] : Object.values(report ?? {})[0];
  if (!Array.isArray(entry?.files)) throw new Error("npm pack --json printed a report this check cannot read.");
  return entry.files.map((f) => f.path);
}

// Reasons this tree must not be published; empty when it may. `packed` is the
// list of paths npm would pack and `packedHashes` their blob ids as they are
// on disk, in the same order. Comparing those with the commit covers a
// modified, untracked, gitignored or case-renamed file alike, and ignores
// anything npm does not ship. A deleted file is the one case it cannot see —
// npm just packs one file fewer — so `deleted` lists those separately.
export function publishBlockers({ version, head, lsRemoteOutput, packed, packedHashes, tree, deleted }) {
  const tag = `v${version}`;
  const blockers = [];
  const tagged = tagCommit(lsRemoteOutput, tag);
  if (!tagged) {
    blockers.push(`Tag ${tag} does not exist on origin yet. Wait for the CI run to pass and create it.`);
  } else if (tagged !== head) {
    blockers.push(
      `HEAD is ${head.slice(0, 7)} but ${tag} points at ${tagged.slice(0, 7)}. Publish from the tag: git fetch origin tag ${tag} && git checkout ${tag}`,
    );
  }
  const absent = packed.filter((path) => !tree.has(path));
  const changed = packed.filter((path, i) => tree.has(path) && tree.get(path) !== packedHashes[i]);
  if (absent.length > 0) {
    blockers.push(`npm would pack files that commit ${head.slice(0, 7)} does not hold: ${absent.join(", ")}`);
  }
  if (changed.length > 0) {
    blockers.push(`npm would pack files that differ from commit ${head.slice(0, 7)}: ${changed.join(", ")}`);
  }
  if (deleted.length > 0) {
    blockers.push(`Git reports files of commit ${head.slice(0, 7)} as deleted, so the package could lack them: ${deleted.join(", ")}`);
  }
  return blockers;
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: REPO, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.slice(0, 3).join(" ")} failed: ${(result.stderr || result.error?.message || "").trim()}`);
  }
  return result.stdout;
}

function main() {
  const { version } = JSON.parse(readFileSync(resolve(REPO, "package.json"), "utf8"));
  const ref = `refs/tags/v${version}`;
  let blockers;
  try {
    // The remote lookup comes first: the files are read after the wait for
    // the network, not before it.
    const lsRemoteOutput = run("git", ["ls-remote", "--tags", "origin", ref, `${ref}^{}`]);
    const packed = packedPaths(run("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"]));
    blockers = publishBlockers({
      version,
      head: run("git", ["rev-parse", "HEAD"]).trim(),
      lsRemoteOutput,
      packed,
      // --no-filters: npm packs the bytes on disk, so those are what is hashed.
      packedHashes: run("git", ["hash-object", "--no-filters", "--", ...packed]).trim().split("\n"),
      tree: treeBlobs(run("git", ["ls-tree", "-r", "-z", "HEAD"])),
      // Staged and unstaged deletions alike.
      deleted: run("git", ["diff", "--name-only", "-z", "--no-renames", "--diff-filter=D", "HEAD"]).split("\0").filter(Boolean),
    });
  } catch (e) {
    blockers = [e.message];
  }
  if (blockers.length > 0) {
    console.error(`Not publishing askaipods@${version}:`);
    for (const b of blockers) console.error(`  - ${b}`);
    process.exit(1);
  }
  console.log(`askaipods@${version}: HEAD is the commit tagged v${version} on origin, and the files to pack match it.`);
}

const isMain = (() => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) main();
