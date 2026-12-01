import { atLeast, filePath, pullRequestPath, type BitbucketClient } from "$client/bitbucket.js";
import { MULTILINE_MIN_VERSION } from "$constants";
import type { AddCommentInput, CommentAnchor, DiffRow, LineType, MultilineSpan } from "$types";
import { CommentSchema, FileDiffSchema } from "$schema";

function fileType(lineType: LineType): "FROM" | "TO" {
  return lineType === "REMOVED" ? "FROM" : "TO";
}

export function buildAnchor(
  input: Pick<AddCommentInput, "path" | "line" | "line_type" | "start_line" | "start_line_type">,
): CommentAnchor | undefined {
  if (input.start_line_type !== undefined && input.start_line === undefined) {
    throw new Error("start_line_type needs start_line");
  }
  if (input.path === undefined) {
    if (input.line !== undefined || input.start_line !== undefined) throw new Error("line and start_line need path");
    return undefined;
  }
  if (input.line === undefined) {
    if (input.start_line !== undefined) throw new Error("start_line needs line");
    return { diffType: "EFFECTIVE", path: input.path };
  }
  if (input.line_type === undefined) throw new Error("line_type is required with line");

  const anchor: CommentAnchor = {
    diffType: "EFFECTIVE",
    path: input.path,
    line: input.line,
    lineType: input.line_type,
    fileType: fileType(input.line_type),
  };
  if (input.start_line === undefined) return anchor;

  const startLineType = input.start_line_type ?? input.line_type;
  if (fileType(startLineType) === anchor.fileType && input.start_line >= input.line) {
    throw new Error("start_line must come before line");
  }
  return { ...anchor, multilineMarker: { startLine: input.start_line, startLineType } };
}

function rowNumber(row: DiffRow): number | undefined {
  return row.type === "REMOVED" ? row.source : row.destination;
}

function bounds(numbers: (number | undefined)[]): { start: number; end: number } | undefined {
  const present = numbers.filter((value) => value !== undefined);
  return present.length === 0 ? undefined : { start: Math.min(...present), end: Math.max(...present) };
}

export function multilineSpan(
  rows: DiffRow[],
  path: string,
  start: { line: number; type: LineType },
  end: { line: number; type: LineType },
): MultilineSpan {
  const find = ({ line, type }: { line: number; type: LineType }): number => {
    const index = rows.findIndex((row) => row.type === type && rowNumber(row) === line);
    if (index === -1) throw new Error(`line ${line} (${type}) is not in the diff of ${path}`);
    return index;
  };
  const first = find(start);
  const last = find(end);
  if (last < first) {
    throw new Error(
      `start_line ${start.line} (${start.type}) comes after line ${end.line} (${end.type}) in the diff of ${path}`,
    );
  }
  const covered = rows.slice(first, last + 1);
  const src = bounds(covered.filter((row) => row.type !== "ADDED").map((row) => row.source));
  const dst = bounds(covered.filter((row) => row.type !== "REMOVED").map((row) => row.destination));
  return {
    ...(src === undefined ? {} : { srcSpanStart: src.start, srcSpanEnd: src.end }),
    ...(dst === undefined ? {} : { dstSpanStart: dst.start, dstSpanEnd: dst.end }),
  };
}

export function createAddCommentHandler(client: BitbucketClient) {
  return async (input: AddCommentInput) => {
    let anchor = buildAnchor(input);
    if (anchor !== undefined && input.parent_id !== undefined)
      throw new Error("Replies inherit the parent's anchor; omit path and line");
    if (input.suggestion !== undefined && anchor?.line === undefined) {
      throw new Error("suggestion needs path, line and line_type");
    }
    if (anchor?.multilineMarker !== undefined) {
      const version = await client.version();
      if (!atLeast(version, MULTILINE_MIN_VERSION)) {
        throw new Error(
          `Multi-line comments need Bitbucket Data Center ${MULTILINE_MIN_VERSION}+; this server runs ${version}`,
        );
      }
      const rows = FileDiffSchema.parse(
        await client.request({
          method: "GET",
          path: `${pullRequestPath(input.project, input.repository, input.pull_request_id)}/diff/${filePath(anchor.path)}`,
          query: { withComments: false },
        }),
      );
      const { startLine, startLineType } = anchor.multilineMarker;
      // DC rejects multilineMarker without multilineSpan: "A multiline comment requires a valid multilineSpan" (10.2.9).
      anchor = {
        ...anchor,
        multilineSpan: multilineSpan(
          rows,
          anchor.path,
          { line: startLine, type: startLineType },
          { line: anchor.line ?? startLine, type: anchor.lineType ?? startLineType },
        ),
      };
    }

    const text =
      input.suggestion === undefined ? input.text : `${input.text}\n\n\`\`\`suggestion\n${input.suggestion}\n\`\`\``;
    const body = await client.request({
      method: "POST",
      path: `${pullRequestPath(input.project, input.repository, input.pull_request_id)}/comments`,
      body: {
        text,
        parent: input.parent_id === undefined ? undefined : { id: input.parent_id },
        anchor,
        severity: input.severity,
        state: input.pending === true ? "PENDING" : undefined,
      },
    });
    return CommentSchema.parse(body);
  };
}
