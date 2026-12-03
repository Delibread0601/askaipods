import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { packedPaths, publishBlockers, tagCommit, treeBlobs } from "../scripts/prepublish-check.mjs";

const A = "a".repeat(40);
const B = "b".repeat(40);
const T = "c".repeat(40);
const H1 = "1".repeat(40);
const H2 = "2".repeat(40);

// A clean checkout of the tagged commit: two packed files, both as committed.
const clean = () => ({
  version: "1.2.3",
  head: A,
  lsRemoteOutput: `${A}\trefs/tags/v1.2.3\n`,
  packed: ["package.json", "skill/askaipods/SKILL.md"],
  packedHashes: [H1, H2],
  tree: new Map([
    ["package.json", H1],
    ["skill/askaipods/SKILL.md", H2],
    ["tests/x.test.mjs", H1],
  ]),
  deleted: [],
});

describe("prepublish check — the package must be the tagged commit", () => {
  test("a lightweight tag resolves to its commit", () => {
    assert.equal(tagCommit(`${A}\trefs/tags/v1.2.3\n`, "v1.2.3"), A);
  });

  test("an annotated tag resolves to the peeled commit, not the tag object", () => {
    const out = `${T}\trefs/tags/v1.2.3\n${A}\trefs/tags/v1.2.3^{}\n`;
    assert.equal(tagCommit(out, "v1.2.3"), A);
  });

  test("another tag with the same prefix is not a match", () => {
    assert.equal(tagCommit(`${A}\trefs/tags/v1.2.30\n`, "v1.2.3"), null);
  });

  test("ls-tree output parses to path -> blob id, spaces in a path included", () => {
    const out = `100644 blob ${H1}\tpackage.json\x00100755 blob ${H2}\texamples/a b.md\x00`;
    assert.deepEqual([...treeBlobs(out)], [["package.json", H1], ["examples/a b.md", H2]]);
  });

  test("the tagged commit with every packed file as committed may publish", () => {
    assert.deepEqual(publishBlockers(clean()), []);
  });

  test("a missing remote tag blocks the publish", () => {
    const blockers = publishBlockers({ ...clean(), lsRemoteOutput: "" });
    assert.equal(blockers.length, 1);
    assert.match(blockers[0], /Tag v1\.2\.3 does not exist on origin/);
  });

  test("a HEAD other than the tagged commit blocks the publish", () => {
    const blockers = publishBlockers({ ...clean(), head: B });
    assert.equal(blockers.length, 1);
    assert.match(blockers[0], /HEAD is bbbbbbb but v1\.2\.3 points at aaaaaaa/);
  });

  test("a packed file edited on disk blocks the publish", () => {
    const blockers = publishBlockers({ ...clean(), packedHashes: [H1, H1] });
    assert.equal(blockers.length, 1);
    assert.match(blockers[0], /differ from commit aaaaaaa: skill\/askaipods\/SKILL\.md$/);
  });

  test("a packed file the commit does not hold blocks the publish — untracked, gitignored, or renamed by case", () => {
    const base = clean();
    const blockers = publishBlockers({
      ...base,
      packed: [...base.packed, "skill/askaipods/debug.log", "skill/askaipods/skill.md"],
      packedHashes: [...base.packedHashes, H1, H2],
    });
    assert.equal(blockers.length, 1);
    assert.match(blockers[0], /does not hold: skill\/askaipods\/debug\.log, skill\/askaipods\/skill\.md$/);
  });

  test("a deleted file of the commit blocks the publish", () => {
    const base = clean();
    const blockers = publishBlockers({
      ...base,
      packed: ["package.json"],
      packedHashes: [H1],
      deleted: ["skill/askaipods/SKILL.md"],
    });
    assert.equal(blockers.length, 1);
    assert.match(blockers[0], /as deleted.*: skill\/askaipods\/SKILL\.md$/);
  });

  test("the pack report is read as npm 9-11 print it (array) and as npm 12 does (keyed by name)", () => {
    const entry = { files: [{ path: "package.json" }, { path: "bin/askaipods.js" }] };
    assert.deepEqual(packedPaths(JSON.stringify([entry])), ["package.json", "bin/askaipods.js"]);
    assert.deepEqual(packedPaths(JSON.stringify({ askaipods: entry })), ["package.json", "bin/askaipods.js"]);
    assert.throws(() => packedPaths("{}"), /cannot read/);
    assert.throws(() => packedPaths("[]"), /cannot read/);
  });

  test("package.json wires the check as prepublishOnly", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    assert.equal(pkg.scripts.prepublishOnly, "node scripts/prepublish-check.mjs");
  });
});
