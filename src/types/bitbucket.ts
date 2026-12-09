import type { z } from "zod";
import type { AnchorOutputSchema, AnchorSchema, CommentOutputSchema, LineTypeSchema, RequestSchema } from "$schema";

export type BitbucketRequest = z.infer<typeof RequestSchema>;

export type LineType = z.infer<typeof LineTypeSchema>;

export type CommentAnchor = {
  diffType: "EFFECTIVE";
  path: string;
  line?: number;
  lineType?: LineType;
  fileType?: "FROM" | "TO";
  multilineMarker?: { startLine: number; startLineType: LineType };
  multilineSpan?: MultilineSpan;
};

export type MultilineSpan = {
  srcSpanStart?: number;
  srcSpanEnd?: number;
  dstSpanStart?: number;
  dstSpanEnd?: number;
};

export type DiffRow = {
  type: LineType;
  source?: number | undefined;
  destination?: number | undefined;
};

export type RawComment = {
  id: number;
  version: number;
  text: string;
  author: string;
  createdDate?: number | undefined;
  updatedDate?: number | undefined;
  severity?: string | undefined;
  state?: string | undefined;
  threadResolved?: boolean | undefined;
  pending?: boolean | undefined;
  anchor?: z.infer<typeof AnchorSchema> | undefined;
  comments?: RawComment[] | undefined;
};

export type CommentView = z.infer<typeof CommentOutputSchema>;

export type AnchorView = z.infer<typeof AnchorOutputSchema>;

export type Call = {
  method: BitbucketRequest["method"];
  url: URL;
  headers: Record<string, string>;
  body: string | FormData | null;
  signal: AbortSignal | undefined;
};
