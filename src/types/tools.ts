import type { z } from "zod";
import type {
  AddCommentInputSchema,
  CreatePullRequestInputSchema,
  ExecuteInputSchema,
  GetPullRequestDiffInputSchema,
  GetPullRequestInputSchema,
  GetPullRequestOutputSchema,
  ListPullRequestsInputSchema,
  ListPullRequestsOutputSchema,
  ManageCommentInputSchema,
  MergePullRequestInputSchema,
  MergePullRequestOutputSchema,
  PullRequestOutputSchema,
  SearchInputSchema,
  SubmitReviewInputSchema,
  UpdatePullRequestInputSchema,
  UploadAttachmentInputSchema,
  UploadAttachmentOutputSchema,
} from "$schema";

export type GetPullRequestInput = z.infer<typeof GetPullRequestInputSchema>;
export type GetPullRequestOutput = z.infer<typeof GetPullRequestOutputSchema>;
export type ListPullRequestsInput = z.infer<typeof ListPullRequestsInputSchema>;
export type ListPullRequestsOutput = z.infer<typeof ListPullRequestsOutputSchema>;
export type PullRequestOutput = z.infer<typeof PullRequestOutputSchema>;
export type GetPullRequestDiffInput = z.infer<typeof GetPullRequestDiffInputSchema>;
export type CreatePullRequestInput = z.infer<typeof CreatePullRequestInputSchema>;
export type UpdatePullRequestInput = z.infer<typeof UpdatePullRequestInputSchema>;
export type MergePullRequestInput = z.infer<typeof MergePullRequestInputSchema>;
export type MergePullRequestOutput = z.infer<typeof MergePullRequestOutputSchema>;
export type UploadAttachmentInput = z.infer<typeof UploadAttachmentInputSchema>;
export type UploadAttachmentOutput = z.infer<typeof UploadAttachmentOutputSchema>;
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
