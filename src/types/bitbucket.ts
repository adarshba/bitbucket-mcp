import type { z } from "zod";
import type { AnchorSchema, LineTypeSchema, RequestSchema } from "$schema";

export type DcRequest = z.infer<typeof RequestSchema>;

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

export type CommentView = {
  id: number;
  version: number;
  author: string;
  text: string;
  created?: string | undefined;
  edited?: string | undefined;
  task?: string | undefined;
  thread_resolved?: true | undefined;
  pending?: true | undefined;
  anchor?: AnchorView | undefined;
  replies?: CommentView[] | undefined;
};

export type AnchorView = {
  path?: string | undefined;
  line?: number | undefined;
  line_type?: string | undefined;
  start_line?: number | undefined;
};

export type Call = {
  method: DcRequest["method"];
  url: URL;
  headers: Record<string, string>;
  body: string | null;
  signal: AbortSignal | undefined;
};
