import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";
import type {
  AddCommentInputSchema,
  CreatePullRequestInputSchema,
  ExecuteInputSchema,
  GetPullRequestDiffInputSchema,
  GetPullRequestInputSchema,
  ListPullRequestsInputSchema,
  ManageCommentInputSchema,
  MergePullRequestInputSchema,
  SearchInputSchema,
  SubmitReviewInputSchema,
  UpdatePullRequestInputSchema,
} from "$schema";

export type Tool = {
  description: string;
  inputSchema: z.ZodObject;
  annotations: ToolAnnotations;
  call: (args: unknown) => Promise<unknown>;
};

export type GetPullRequestInput = z.infer<typeof GetPullRequestInputSchema>;
export type ListPullRequestsInput = z.infer<typeof ListPullRequestsInputSchema>;
export type GetPullRequestDiffInput = z.infer<typeof GetPullRequestDiffInputSchema>;
export type CreatePullRequestInput = z.infer<typeof CreatePullRequestInputSchema>;
export type UpdatePullRequestInput = z.infer<typeof UpdatePullRequestInputSchema>;
export type MergePullRequestInput = z.infer<typeof MergePullRequestInputSchema>;
export type AddCommentInput = z.infer<typeof AddCommentInputSchema>;
export type ManageCommentInput = z.infer<typeof ManageCommentInputSchema>;
export type SubmitReviewInput = z.infer<typeof SubmitReviewInputSchema>;
export type SearchInput = z.infer<typeof SearchInputSchema>;
export type ExecuteInput = z.infer<typeof ExecuteInputSchema>;

export type DiffFile = {
  path: string;
  from?: string;
  status?: "added" | "deleted" | "renamed" | "binary";
  added: number;
  removed: number;
};
