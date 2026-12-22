// Runs under Node.js and as a native executable (npm run test:dual).
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseStatus } from "../../src/server/status-parser.ts";

const H = "0".repeat(40);
const parse = (...records: string[]) => parseStatus(records.join("\0") + "\0");

test("headers: branch, upstream, ahead and behind", () => {
  const { branch } = parse(
    `# branch.oid ${H}`,
    "# branch.head main",
    "# branch.upstream origin/main",
    "# branch.ab +12 -3",
  );
  assert.equal(branch.head, "main");
  assert.equal(branch.upstream, "origin/main");
  assert.equal(branch.ahead, 12);
  assert.equal(branch.behind, 3);
  assert.equal(branch.unborn, false);
});

test("headers: unborn and detached", () => {
  assert.equal(parse("# branch.oid (initial)").branch.unborn, true);
  const detached = parse("# branch.head (detached)").branch;
  assert.equal(detached.detached, true);
  assert.equal(detached.head, null);
});

test("a partially staged file appears in both sections", () => {
  const { files, stagedCount, unstagedCount } = parse(
    `1 MM N... 100644 100644 100644 ${H} ${H} src/a.ts`,
  );
  assert.equal(stagedCount, 1);
  assert.equal(unstagedCount, 1);
  assert.equal(
    files.map((f) => f.id).join(),
    "staged:src/a.ts,unstaged:src/a.ts",
  );
  assert.equal(files.map((f) => f.kind).join(), "modified,modified");
});

test("every status code maps to its kind", () => {
  for (const [code, kind] of [
    ["M", "modified"],
    ["A", "added"],
    ["D", "deleted"],
    ["T", "typechange"],
  ]) {
    const { files } = parse(`1 ${code}. N... 1 1 1 ${H} ${H} f`);
    assert.equal(files[0]?.kind, kind);
    assert.equal(files[0]?.section, "staged");
  }
});

test("renames keep the old path and the similarity", () => {
  const { files } = parse(
    `2 R. N... 100644 100644 100644 ${H} ${H} R087 new name.txt`,
    "old name.txt",
    "? after",
  );
  assert.equal(files.length, 2);
  assert.equal(files[0]?.kind, "renamed");
  assert.equal(files[0]?.path, "new name.txt");
  assert.equal(files[0]?.oldPath, "old name.txt");
  assert.equal(files[0]?.similarity, 87);
  assert.equal(files[1]?.path, "after");
});

test("copies, unmerged and ignored entries", () => {
  const { files } = parse(
    `2 C. N... 1 1 1 ${H} ${H} C100 copy`,
    "source",
    `u UU N... 1 1 1 1 ${H} ${H} ${H} conflict file`,
    "! ignored",
  );
  assert.equal(
    files.map((f) => `${f.kind}:${f.path}`).join(),
    "copied:copy,unmerged:conflict file",
  );
});

test("paths survive byte for byte", () => {
  for (const path of [
    "a  b",
    " lead",
    "trail ",
    "tab\there",
    "new\nline",
    "-dash",
    "ünï/日本語",
    "🎉.txt",
    '"quoted"',
    "back\\slash",
  ]) {
    assert.equal(parse(`? ${path}`).files[0]?.path, path);
    assert.equal(
      parse(`1 M. N... 1 1 1 ${H} ${H} ${path}`).files[0]?.path,
      path,
    );
  }
});

test("a large status", () => {
  const records = Array.from({ length: 5000 }, (_, i) => `? dir/file-${i}.txt`);
  const { files, unstagedCount } = parse(...records);
  assert.equal(unstagedCount, 5000);
  assert.equal(files[4999]?.path, "dir/file-4999.txt");
});

test("empty and truncated input", () => {
  assert.equal(parseStatus("").files.length, 0);
  assert.equal(parse("1 M.").files[0]?.path, "");
});
