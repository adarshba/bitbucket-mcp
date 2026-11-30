import { describe, expect, test } from "bun:test";
import { summarizeDiff } from "$tools/get-pull-request-diff.js";

const DC_DIFF = [
  "diff --git src://src/app.ts dst://src/app.ts",
  "index 1111111..2222222 100644",
  "--- src://src/app.ts",
  "+++ dst://src/app.ts",
  "@@ -1,3 +1,4 @@",
  " keep",
  "-old",
  "+new",
  "+++plus line that starts with pluses",
  "\\ No newline at end of file",
  "diff --git src://docs/new.md dst://docs/new.md",
  "new file mode 100644",
  "--- /dev/null",
  "+++ dst://docs/new.md",
  "@@ -0,0 +1,2 @@",
  "+# Title",
  "+",
  "diff --git src://legacy.ts dst://legacy.ts",
  "deleted file mode 100644",
  "--- src://legacy.ts",
  "+++ /dev/null",
  "@@ -1,2 +0,0 @@",
  "-a",
  "--- b looks like a header",
  "diff --git src://old/name.ts dst://new/name.ts",
  "similarity index 90%",
  "rename from old/name.ts",
  "rename to new/name.ts",
  "--- src://old/name.ts",
  "+++ dst://new/name.ts",
  "@@ -1 +1 @@",
  "-x",
  "+y",
  "diff --git src://logo.png dst://logo.png",
  "Binary files src://logo.png and dst://logo.png differ",
  "diff --git src://moved.txt dst://renamed.txt",
  "similarity index 100%",
  "rename from moved.txt",
  "rename to renamed.txt",
  "",
].join("\n");

describe("summarizeDiff", () => {
  test("counts lines per file from DC src:// and dst:// headers", () => {
    expect(summarizeDiff(DC_DIFF)).toEqual([
      { path: "src/app.ts", added: 2, removed: 1 },
      { path: "docs/new.md", status: "added", added: 2, removed: 0 },
      { path: "legacy.ts", status: "deleted", added: 0, removed: 2 },
      { path: "new/name.ts", from: "old/name.ts", status: "renamed", added: 1, removed: 1 },
      { path: "logo.png", status: "binary", added: 0, removed: 0 },
      { path: "renamed.txt", from: "moved.txt", status: "renamed", added: 0, removed: 0 },
    ]);
  });

  test('splits DC headers on dst:// when paths contain " b/"', () => {
    const diff = [
      "diff --git src://a b/x.sh dst://a b/x.sh",
      "old mode 100644",
      "new mode 100755",
      "diff --git src://docs/my b/logo.png dst://docs/my b/logo.png",
      "Binary files src://docs/my b/logo.png and dst://docs/my b/logo.png differ",
      "diff --git src://old b/a b.txt dst://new b/a b.txt",
      "similarity index 100%",
      "rename from old b/a b.txt",
      "rename to new b/a b.txt",
      "",
    ].join("\n");
    expect(summarizeDiff(diff)).toEqual([
      { path: "a b/x.sh", added: 0, removed: 0 },
      { path: "docs/my b/logo.png", status: "binary", added: 0, removed: 0 },
      { path: "new b/a b.txt", from: "old b/a b.txt", status: "renamed", added: 0, removed: 0 },
    ]);
  });

  test("reads git a/ and b/ headers too", () => {
    expect(summarizeDiff("diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-1\n+2\n")).toEqual([
      { path: "x.ts", added: 1, removed: 1 },
    ]);
  });

  test("returns nothing for an empty diff", () => {
    expect(summarizeDiff("")).toEqual([]);
  });
});
