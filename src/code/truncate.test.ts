import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { MAX_CHARS, format } from "$code/truncate.js";
import { TRUNCATION_MARKER } from "$constants";

const EnvelopeSchema = z.object({ result: z.json(), logs: z.array(z.string()) });
const ListSchema = z.object({ result: z.array(z.json()), logs: z.array(z.string()) });

describe("format", () => {
  test("pretty-prints small values untouched", () => {
    expect(format({ a: [1, 2] }, true)).toBe(JSON.stringify({ a: [1, 2] }, null, 2));
  });

  test("cuts a long list to valid JSON with a marker", () => {
    const rows = Array.from({ length: 5000 }, (_, id) => ({ id, title: `Pull request ${id}`, state: "OPEN" }));
    const text = format({ result: rows, logs: [] }, true);
    expect(text.length).toBeLessThanOrEqual(MAX_CHARS);
    const parsed = ListSchema.parse(JSON.parse(text));
    expect(parsed.logs).toEqual([]);
    expect(parsed.result[0]).toEqual(rows[0]);
    expect(parsed.result.at(-1)).toMatch(new RegExp(`^${TRUNCATION_MARKER} \\d+ more items$`, "u"));
  });

  test("cuts a long string such as a diff", () => {
    const diff = '+line with "quotes" and \\ slashes\n'.repeat(10_000);
    const text = format({ result: diff, logs: ["x"] }, true);
    expect(text.length).toBeLessThanOrEqual(MAX_CHARS);
    expect(EnvelopeSchema.parse(JSON.parse(text)).result).toContain(`${TRUNCATION_MARKER} ${diff.length} chars`);
  });

  test("stays within the cap for wide nested objects", () => {
    const wide = Object.fromEntries(
      Array.from({ length: 3000 }, (_, i) => [`key_${i}`, { nested: "v".repeat(50), list: [i, i + 1] }]),
    );
    const text = format(wide, true);
    expect(text.length).toBeLessThanOrEqual(MAX_CHARS);
    expect(z.record(z.string(), z.json()).safeParse(JSON.parse(text)).success).toBe(true);
  });

  test("returns everything when truncate is false", () => {
    const rows = Array.from({ length: 5000 }, (_, id) => ({ id }));
    expect(z.array(z.json()).parse(JSON.parse(format(rows, false)))).toHaveLength(5000);
  });
});
