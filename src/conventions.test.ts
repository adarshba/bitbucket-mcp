import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Glob } from "bun";

const SOURCES = [...new Glob("{src,scripts}/**/*.ts").scanSync()].filter((file) => !file.endsWith(".test.ts"));

function code(file: string): string {
  return readFileSync(file, "utf-8").replaceAll(/`(?:\\[\s\S]|[^\\`])*`/gu, "``");
}

// oxlint has no rule that bans dynamic imports, so this check stands in for one.
test("source uses static imports only", () => {
  expect(SOURCES.filter((file) => /\bimport\s*\(/u.test(code(file)))).toEqual([]);
});

test("type declarations live in src/types", () => {
  const declaration = /^\s*(?:export\s+)?(?:declare\s+)?(?:type\s+[A-Za-z_$][\w$]*\s*[=<]|interface\s)/mu;
  expect(SOURCES.filter((file) => !file.startsWith("src/types/") && declaration.test(code(file)))).toEqual([]);
});
