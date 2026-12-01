import { describe, expect, test } from "bun:test";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { BitbucketClient } from "$client/bitbucket.js";
import { loadConfig } from "$config/loader.js";
import { FileDiffSchema } from "$schema";
import { buildAnchor, createAddCommentHandler, multilineSpan } from "$tools/add-comment.js";

describe("buildAnchor", () => {
  test("no path means a general comment", () => {
    expect(buildAnchor({})).toBeUndefined();
  });

  test("path alone anchors to the file", () => {
    expect(buildAnchor({ path: "src/app.ts" })).toEqual({ diffType: "EFFECTIVE", path: "src/app.ts" });
  });

  test("single added line anchors to the new file", () => {
    expect(buildAnchor({ path: "src/app.ts", line: 12, line_type: "ADDED" })).toEqual({
      diffType: "EFFECTIVE",
      path: "src/app.ts",
      line: 12,
      lineType: "ADDED",
      fileType: "TO",
    });
  });

  test("removed line anchors to the old file", () => {
    expect(buildAnchor({ path: "src/app.ts", line: 7, line_type: "REMOVED" })).toMatchObject({ fileType: "FROM" });
  });

  test("range sends a multilineMarker ending at line", () => {
    expect(buildAnchor({ path: "src/app.ts", line: 20, line_type: "ADDED", start_line: 15 })).toEqual({
      diffType: "EFFECTIVE",
      path: "src/app.ts",
      line: 20,
      lineType: "ADDED",
      fileType: "TO",
      multilineMarker: { startLine: 15, startLineType: "ADDED" },
    });
  });

  test("range may start on a different segment type", () => {
    expect(
      buildAnchor({ path: "a.ts", line: 9, line_type: "ADDED", start_line: 4, start_line_type: "CONTEXT" }),
    ).toMatchObject({ multilineMarker: { startLine: 4, startLineType: "CONTEXT" } });
  });

  test("rejects inconsistent input", () => {
    expect(() => buildAnchor({ line: 3, line_type: "ADDED" })).toThrow("line and start_line need path");
    expect(() => buildAnchor({ path: "a.ts", line: 3 })).toThrow("line_type is required with line");
    expect(() => buildAnchor({ path: "a.ts", start_line: 3 })).toThrow("start_line needs line");
    expect(() => buildAnchor({ path: "a.ts", line: 3, line_type: "ADDED", start_line: 3 })).toThrow(
      "start_line must come before line",
    );
    expect(() => buildAnchor({ path: "a.ts", line: 3, line_type: "ADDED", start_line_type: "ADDED" })).toThrow(
      "start_line_type needs start_line",
    );
  });
});

describe("createAddCommentHandler", () => {
  test("refuses a range comment on a server older than 9.2 without posting", async () => {
    const seen: string[] = [];
    const server = createServer((req, res) => {
      seen.push(`${req.method ?? ""} ${req.url ?? ""}`);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ version: "9.1.4" }));
    });
    await once(server.listen(0, "127.0.0.1"), "listening");
    try {
      const address: AddressInfo | string | null = server.address();
      if (address === null || typeof address === "string") throw new Error("Server has no port");
      const { config } = loadConfig({ BITBUCKET_BASE_URL: `http://127.0.0.1:${address.port}`, BITBUCKET_TOKEN: "t" });
      const add = createAddCommentHandler(new BitbucketClient(config));
      const failure = await add({
        project: "P",
        repository: "r",
        pull_request_id: 1,
        text: "x",
        path: "a.ts",
        line: 5,
        line_type: "ADDED",
        start_line: 2,
      }).catch(String);
      expect(failure).toBe("Error: Multi-line comments need Bitbucket Data Center 9.2+; this server runs 9.1.4");
      expect(seen).toEqual(["GET /rest/api/latest/application-properties"]);
    } finally {
      server.close();
    }
  });
});

const added = (destination: number) => ({ type: "ADDED" as const, destination });
const removed = (source: number) => ({ type: "REMOVED" as const, source });
const context = (source: number, destination: number) => ({ type: "CONTEXT" as const, source, destination });

describe("multilineSpan", () => {
  const rows = [context(8, 8), removed(9), removed(10), added(9), added(10), added(11), context(11, 12)];

  test("an all-ADDED range spans the destination side only", () => {
    expect(multilineSpan(rows, "a.ts", { line: 9, type: "ADDED" }, { line: 11, type: "ADDED" })).toEqual({
      dstSpanStart: 9,
      dstSpanEnd: 11,
    });
  });

  test("a CONTEXT to ADDED range spans both sides", () => {
    expect(multilineSpan(rows, "a.ts", { line: 8, type: "CONTEXT" }, { line: 10, type: "ADDED" })).toEqual({
      srcSpanStart: 8,
      srcSpanEnd: 10,
      dstSpanStart: 8,
      dstSpanEnd: 10,
    });
  });

  test("a REMOVED-only range spans the source side only", () => {
    expect(multilineSpan(rows, "a.ts", { line: 9, type: "REMOVED" }, { line: 10, type: "REMOVED" })).toEqual({
      srcSpanStart: 9,
      srcSpanEnd: 10,
    });
  });

  test("an endpoint outside the diff is refused", () => {
    expect(() => multilineSpan(rows, "a.ts", { line: 2, type: "ADDED" }, { line: 11, type: "ADDED" })).toThrow(
      "line 2 (ADDED) is not in the diff of a.ts",
    );
    expect(() => multilineSpan(rows, "a.ts", { line: 9, type: "ADDED" }, { line: 12, type: "REMOVED" })).toThrow(
      "line 12 (REMOVED) is not in the diff of a.ts",
    );
  });

  test("an end before the start in diff order is refused", () => {
    expect(() => multilineSpan(rows, "a.ts", { line: 9, type: "ADDED" }, { line: 10, type: "REMOVED" })).toThrow(
      "start_line 9 (ADDED) comes after line 10 (REMOVED) in the diff of a.ts",
    );
  });
});

describe("FileDiffSchema", () => {
  const hunk = { segments: [{ type: "CONTEXT", lines: [{ source: 1, destination: 1 }] }] };

  test("reads a single diff and a diffs page alike", () => {
    expect(FileDiffSchema.parse({ hunks: [hunk] })).toEqual([context(1, 1)]);
    expect(FileDiffSchema.parse({ fromHash: "a", diffs: [{ hunks: [hunk] }, { binary: true }] })).toEqual([
      context(1, 1),
    ]);
  });
});
