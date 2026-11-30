import { describe, expect, test } from "bun:test";
import { AutoMergeSchema, CommentSchema, MergeabilitySchema, PullRequestSchema } from "$schema";

const user = { name: "jdoe", displayName: "" };

describe("response decoders", () => {
  test("auto-merge request is compacted", () => {
    expect(
      AutoMergeSchema.parse({ strategyId: "squash", toRefId: "refs/heads/main", fromHash: "abc", createdDate: 0 }),
    ).toEqual({ strategy: "squash", target: "refs/heads/main", commit: "abc", requested: "1970-01-01T00:00:00.000Z" });
    expect(AutoMergeSchema.parse({})).toEqual({
      strategy: undefined,
      target: undefined,
      commit: undefined,
      requested: undefined,
    });
  });

  test("merge vetoes without detail keep the summary only", () => {
    expect(
      MergeabilitySchema.parse({ canMerge: false, vetoes: [{ summaryMessage: "Blocked", detailedMessage: "" }] }),
    ).toMatchObject({ can_merge: false, vetoes: ["Blocked"] });
  });

  test("users fall back to the username and reviewers are summarised", () => {
    const repository = { slug: "app", project: { key: "P" } };
    const pr = PullRequestSchema.parse({
      id: 1,
      version: 0,
      title: "t",
      state: "OPEN",
      author: { user },
      fromRef: { id: "refs/heads/f", displayId: "f", repository },
      toRef: { id: "refs/heads/m", displayId: "m", repository },
      reviewers: [
        { user: { name: "a", displayName: "A" }, status: "APPROVED" },
        { user: { name: "b", displayName: "B" }, status: "NEEDS_WORK" },
        { user: { name: "c" }, status: "UNAPPROVED" },
      ],
    });
    expect(pr).toMatchObject({ author: "jdoe", reviewers: { approved: ["A"], needs_work: ["B"], pending: 1 } });
  });

  test("a destination-only span, as DC echoes for an all-ADDED range, gives start_line", () => {
    expect(
      CommentSchema.parse({
        id: 1,
        version: 0,
        text: "x",
        author: user,
        anchor: {
          path: "a.ts",
          line: 3,
          lineType: "ADDED",
          fileType: "TO",
          multilineSpan: { dstSpanStart: 1, dstSpanEnd: 3 },
        },
      }),
    ).toMatchObject({ anchor: { path: "a.ts", line: 3, start_line: 1 } });
  });

  test("anchor paths given as RestPath objects are joined", () => {
    expect(
      CommentSchema.parse({
        id: 1,
        version: 0,
        text: "x",
        author: user,
        anchor: { path: { components: ["src", "a.ts"] }, line: 3, lineType: "REMOVED", fileType: "FROM" },
      }),
    ).toMatchObject({ anchor: { path: "src/a.ts", line: 3, line_type: "REMOVED" } });
  });
});
