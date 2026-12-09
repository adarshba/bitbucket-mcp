import { z } from "zod";
import type { AnchorView, CommentView, DiffRow, PullRequestOutput, RawComment, UploadAttachmentOutput } from "$types";
import { DEFAULT_CODE_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, LIST_PAGE_LIMIT, PAGE_LIMIT } from "$constants";

export const EnvSchema = z.object({
  BITBUCKET_BASE_URL: z.url({ protocol: /^https?$/u }),
  BITBUCKET_TOKEN: z.string().min(1),
  BITBUCKET_USERNAME: z.string().optional(),
  BITBUCKET_TOOLS: z.enum(["all", "code", "curated"]).default("all"),
  BITBUCKET_READ_ONLY: z.enum(["true", "false"]).default("false"),
  BITBUCKET_TIMEOUT_MS: z.coerce.number().int().positive().default(DEFAULT_TIMEOUT_MS),
  BITBUCKET_CODE_TIMEOUT_MS: z.coerce.number().int().positive().default(DEFAULT_CODE_TIMEOUT_MS),
});

export const RequestSchema = z.strictObject({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: z.string(),
  query: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]).optional()).optional(),
  body: z.unknown().optional(),
  accept: z.string().optional(),
});

export const LineTypeSchema = z.enum(["ADDED", "REMOVED", "CONTEXT"]);

const FileDiffHunksSchema = z.object({
  hunks: z
    .array(
      z.object({
        segments: z.array(
          z.object({
            type: LineTypeSchema,
            lines: z.array(z.object({ source: z.number().optional(), destination: z.number().optional() })),
          }),
        ),
      }),
    )
    .default([]),
});

export const FileDiffSchema = z
  .union([z.object({ diffs: z.array(FileDiffHunksSchema) }), FileDiffHunksSchema])
  .transform((diff): DiffRow[] =>
    ("diffs" in diff ? diff.diffs : [diff]).flatMap((file) =>
      file.hunks.flatMap((hunk) =>
        hunk.segments.flatMap((segment) =>
          segment.lines.map((line) => ({ type: segment.type, source: line.source, destination: line.destination })),
        ),
      ),
    ),
  );

export const ErrorBodySchema = z.object({
  errors: z.array(z.object({ message: z.string().nullish() })),
});

export const ApplicationPropertiesSchema = z.object({
  version: z.string(),
});

function isoDate(epochMs: number | undefined): string | undefined {
  return epochMs === undefined ? undefined : new Date(epochMs).toISOString();
}

function page<T extends z.ZodType>(item: T) {
  return z.object({
    values: z.array(item),
    isLastPage: z.boolean().default(true),
    nextPageStart: z.number().nullish(),
  });
}

const UserSchema = z
  .object({ name: z.string(), displayName: z.string().optional() })
  .transform((user) => (user.displayName === undefined || user.displayName === "" ? user.name : user.displayName));

const RefSchema = z
  .object({
    id: z.string(),
    displayId: z.string(),
    latestCommit: z.string().nullish(),
    repository: z.object({ slug: z.string(), project: z.object({ key: z.string() }) }),
  })
  .transform((ref) => ({
    branch: ref.displayId,
    commit: ref.latestCommit ?? undefined,
    repository: `${ref.repository.project.key}/${ref.repository.slug}`,
  }));

const ParticipantSchema = z.object({ user: UserSchema, status: z.string().optional() });

const ReviewersSchema = z
  .array(ParticipantSchema)
  .default([])
  .transform((reviewers) => {
    const named = (status: string) =>
      reviewers.filter((reviewer) => reviewer.status === status).map(({ user }) => user);
    const approved = named("APPROVED");
    const needsWork = named("NEEDS_WORK");
    return { approved, needs_work: needsWork, pending: reviewers.length - approved.length - needsWork.length };
  });

export const PullRequestSchema = z
  .object({
    id: z.number(),
    version: z.number(),
    title: z.string(),
    description: z.string().nullish(),
    state: z.string(),
    draft: z.boolean().optional(),
    author: ParticipantSchema,
    fromRef: RefSchema,
    toRef: RefSchema,
    reviewers: ReviewersSchema,
    createdDate: z.number().optional(),
    updatedDate: z.number().optional(),
    links: z.object({ self: z.array(z.object({ href: z.string() })).optional() }).optional(),
  })
  .transform((pr): PullRequestOutput => ({
    id: pr.id,
    version: pr.version,
    title: pr.title,
    description: pr.description ?? undefined,
    state: pr.state,
    draft: pr.draft === true ? true : undefined,
    author: pr.author.user,
    from: pr.fromRef,
    to: pr.toRef,
    reviewers: pr.reviewers,
    created: isoDate(pr.createdDate),
    updated: isoDate(pr.updatedDate),
    url: pr.links?.self?.[0]?.href,
  }));

export const PullRequestPageSchema = page(PullRequestSchema);

export const PullRequestEditableSchema = z.object({
  version: z.number(),
  title: z.string(),
  description: z.string().nullish(),
  fromRef: z.object({ latestCommit: z.string().nullish() }),
  reviewers: z
    .array(
      z.object({ user: z.object({ name: z.string(), slug: z.string().optional() }), status: z.string().optional() }),
    )
    .default([]),
});

const PathSchema = z.union([
  z.string(),
  z.object({ components: z.array(z.string()) }).transform((path) => path.components.join("/")),
]);

export const AnchorSchema = z.object({
  path: PathSchema.optional(),
  line: z.number().optional(),
  lineType: z.string().optional(),
  fileType: z.string().optional(),
  multilineSpan: z
    .object({
      srcSpanStart: z.number().optional(),
      srcSpanEnd: z.number().optional(),
      dstSpanStart: z.number().optional(),
      dstSpanEnd: z.number().optional(),
    })
    .optional(),
});

const RawCommentSchema: z.ZodType<RawComment> = z.lazy(() =>
  z.object({
    id: z.number(),
    version: z.number(),
    text: z.string(),
    author: UserSchema,
    createdDate: z.number().optional(),
    updatedDate: z.number().optional(),
    severity: z.string().optional(),
    state: z.string().optional(),
    threadResolved: z.boolean().optional(),
    pending: z.boolean().optional(),
    anchor: AnchorSchema.optional(),
    comments: z.array(RawCommentSchema).optional(),
  }),
);

function compactAnchor(anchor: z.infer<typeof AnchorSchema>): AnchorView {
  const span = anchor.multilineSpan;
  const start = anchor.fileType === "FROM" ? span?.srcSpanStart : span?.dstSpanStart;
  return {
    path: anchor.path,
    line: anchor.line,
    line_type: anchor.lineType,
    start_line: start !== undefined && start !== anchor.line ? start : undefined,
  };
}

function compactComment(comment: RawComment): CommentView {
  const edited = comment.updatedDate === comment.createdDate ? undefined : comment.updatedDate;
  return {
    id: comment.id,
    version: comment.version,
    author: comment.author,
    text: comment.text,
    created: isoDate(comment.createdDate),
    edited: isoDate(edited),
    task: comment.severity === "BLOCKER" ? comment.state : undefined,
    thread_resolved: comment.threadResolved === true ? true : undefined,
    pending: comment.pending === true || comment.state === "PENDING" ? true : undefined,
    anchor: comment.anchor?.path === undefined ? undefined : compactAnchor(comment.anchor),
    replies:
      comment.comments === undefined || comment.comments.length === 0
        ? undefined
        : comment.comments.map((reply) => compactComment(reply)),
  };
}

export const CommentSchema = RawCommentSchema.transform(compactComment);

export const CommentPageSchema = page(CommentSchema);

export const CommentThreadsSchema = page(
  z.object({ action: z.string(), comment: RawCommentSchema.optional() }),
).transform((activities) => {
  const comments = new Map<number, RawComment>();
  for (const { comment } of activities.values) {
    if (comment !== undefined) comments.set(comment.id, comment);
  }
  const nested = new Set<number>();
  function collect(comment: RawComment): void {
    for (const reply of comment.comments ?? []) {
      nested.add(reply.id);
      collect(reply);
    }
  }
  for (const comment of comments.values()) collect(comment);
  return {
    threads: [...comments.values()]
      .filter((comment) => !nested.has(comment.id))
      .map((comment) => compactComment(comment)),
    isLastPage: activities.isLastPage,
    nextPageStart: activities.nextPageStart,
  };
});

export const VersionSchema = z.object({ version: z.number() });

export const MergeabilitySchema = z
  .object({
    canMerge: z.boolean(),
    conflicted: z.boolean().optional(),
    outcome: z.string().optional(),
    vetoes: z.array(z.object({ summaryMessage: z.string(), detailedMessage: z.string().nullish() })).default([]),
  })
  .transform((merge) => ({
    can_merge: merge.canMerge,
    conflicted: merge.conflicted,
    outcome: merge.outcome,
    vetoes: merge.vetoes.map((veto) =>
      veto.detailedMessage === undefined || veto.detailedMessage === null || veto.detailedMessage === ""
        ? veto.summaryMessage
        : `${veto.summaryMessage}: ${veto.detailedMessage}`,
    ),
  }));

export const AutoMergeSchema = z
  .object({
    strategyId: z.string().nullish(),
    toRefId: z.string().nullish(),
    fromHash: z.string().nullish(),
    createdDate: z.number().optional(),
  })
  .transform((auto) => ({
    strategy: auto.strategyId ?? undefined,
    target: auto.toRefId ?? undefined,
    commit: auto.fromHash ?? undefined,
    requested: isoDate(auto.createdDate),
  }));

const RefOutput = z.strictObject({ branch: z.string(), commit: z.string().optional(), repository: z.string() });

export const PullRequestOutputSchema = z.strictObject({
  id: z.number(),
  version: z.number(),
  title: z.string(),
  description: z.string().optional(),
  state: z.string(),
  draft: z.literal(true).optional(),
  author: z.string(),
  from: RefOutput,
  to: RefOutput,
  reviewers: z.strictObject({ approved: z.array(z.string()), needs_work: z.array(z.string()), pending: z.number() }),
  created: z.string().optional(),
  updated: z.string().optional(),
  url: z.string().optional(),
});

export const AnchorOutputSchema = z.strictObject({
  path: z.string().optional(),
  line: z.number().optional(),
  line_type: z.string().optional(),
  start_line: z.number().optional(),
});

export const CommentOutputSchema = z.strictObject({
  id: z.number(),
  version: z.number(),
  author: z.string(),
  text: z.string(),
  created: z.string().optional(),
  edited: z.string().optional(),
  task: z.string().optional(),
  thread_resolved: z.literal(true).optional(),
  pending: z.literal(true).optional(),
  anchor: AnchorOutputSchema.optional(),
  get replies() {
    return z.array(CommentOutputSchema).optional();
  },
});

const Failure = z.strictObject({ error: z.string() });
const Comments = z.union([z.array(CommentOutputSchema), Failure]);

export const GetPullRequestOutputSchema = PullRequestOutputSchema.extend({
  my_status: z.string().optional(),
  merge: z
    .union([
      z.strictObject({
        can_merge: z.boolean(),
        conflicted: z.boolean().optional(),
        outcome: z.string().optional(),
        vetoes: z.array(z.string()),
      }),
      Failure,
    ])
    .optional(),
  auto_merge: z
    .union([
      z.strictObject({
        strategy: z.string().optional(),
        target: z.string().optional(),
        commit: z.string().optional(),
        requested: z.string().optional(),
      }),
      Failure,
    ])
    .optional(),
  open_tasks: Comments,
  comment_threads: Comments,
  more_comments: z.literal(true).optional(),
  pending_review_comments: Comments,
});

export const ListPullRequestsOutputSchema = z.strictObject({
  pull_requests: z.array(PullRequestOutputSchema),
  next_start: z.number().optional(),
});

export const MergePullRequestOutputSchema = PullRequestOutputSchema.extend({
  auto_merge: z.literal("requested").optional(),
});

export const UploadAttachmentOutputSchema = z.strictObject({
  id: z.string(),
  link: z.string().describe("attachment: link to put in descriptions and comments"),
});

const AttachmentId = z.union([z.string(), z.number()]).transform(String);

export const AttachmentUploadSchema = z
  .union([
    z.object({
      attachments: z.tuple([
        z.object({ id: AttachmentId, links: z.object({ attachment: z.object({ href: z.string() }) }) }),
      ]),
    }),
    z.object({ id: AttachmentId, url: z.string() }),
  ])
  .transform((body): UploadAttachmentOutput => {
    if ("attachments" in body) {
      const [{ id, links }] = body.attachments;
      return { id, link: links.attachment.href };
    }
    return { id: body.id, link: body.url };
  });

const ProjectInput = z.string().min(1).describe("Project key, e.g. PROJ (use ~user for a personal project)");
const RepositoryInput = z.string().min(1).describe("Repository slug");
const PullRequestIdInput = z.number().int().positive().describe("Pull request ID");

export const GetPullRequestInputSchema = z.object({
  project: ProjectInput,
  repository: RepositoryInput,
  pull_request_id: PullRequestIdInput,
});

export const ListPullRequestsInputSchema = z.object({
  project: ProjectInput.optional().describe(
    "Project key; omit with repository to list your dashboard across all repositories",
  ),
  repository: RepositoryInput.optional(),
  state: z.enum(["OPEN", "MERGED", "DECLINED", "ALL"]).default("OPEN"),
  draft: z.boolean().optional().describe("Only drafts (true) or only ready PRs (false); repository listing only"),
  role: z.enum(["AUTHOR", "REVIEWER", "PARTICIPANT"]).optional().describe("Your role; dashboard listing only"),
  filter_text: z.string().optional().describe("Match title or description; repository listing only"),
  start: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(PAGE_LIMIT).default(LIST_PAGE_LIMIT),
});

export const GetPullRequestDiffInputSchema = z.object({
  project: ProjectInput,
  repository: RepositoryInput,
  pull_request_id: PullRequestIdInput,
  path: z.string().optional().describe("Limit the diff to one file path"),
  context_lines: z.number().int().min(0).max(100).optional(),
  ignore_whitespace: z.boolean().optional(),
  full: z
    .boolean()
    .default(false)
    .describe("Return the whole diff even when large; otherwise a large diff returns a per-file summary"),
});

export const CreatePullRequestInputSchema = z.object({
  project: ProjectInput,
  repository: RepositoryInput,
  title: z.string().min(1),
  source_branch: z.string().min(1).describe("Branch name or full ref"),
  target_branch: z.string().min(1).describe("Branch name or full ref"),
  description: z.string().optional(),
  reviewers: z.array(z.string().min(1)).optional().describe("Reviewer usernames"),
  draft: z.boolean().optional().describe("Create as draft (DC 8.18+)"),
  source_project: z.string().min(1).optional().describe("Fork project key when the source branch lives in a fork"),
  source_repository: z.string().min(1).optional().describe("Fork repository slug"),
});

export const UpdatePullRequestInputSchema = z.object({
  project: ProjectInput,
  repository: RepositoryInput,
  pull_request_id: PullRequestIdInput,
  title: z.string().min(1).optional(),
  description: z.string().optional(),
  target_branch: z.string().min(1).optional(),
  reviewers: z.array(z.string().min(1)).optional().describe("Replaces the reviewer list"),
  draft: z.boolean().optional().describe("Mark as draft or ready for review (DC 8.18+)"),
});

export const MergePullRequestInputSchema = z.object({
  project: ProjectInput,
  repository: RepositoryInput,
  pull_request_id: PullRequestIdInput,
  message: z.string().optional().describe("Merge commit message"),
  strategy: z.string().optional().describe("Merge strategy ID, e.g. no-ff, squash, rebase-no-ff"),
  auto_merge: z.boolean().optional().describe("Merge automatically once checks pass instead of now (DC 8.15+)"),
});

export const UploadAttachmentInputSchema = z.object({
  project: ProjectInput,
  repository: RepositoryInput,
  path: z.string().min(1).describe("Absolute path of the local file to upload"),
});

export const AddCommentInputSchema = z.object({
  project: ProjectInput,
  repository: RepositoryInput,
  pull_request_id: PullRequestIdInput,
  text: z.string().min(1).describe("Markdown comment text"),
  parent_id: z.number().int().positive().optional().describe("Reply to this comment"),
  path: z.string().min(1).optional().describe("File path for a file or inline comment"),
  line: z.number().int().positive().optional().describe("Line for an inline comment; the last line of a range"),
  line_type: LineTypeSchema.optional().describe("Diff segment of line; required with line"),
  start_line: z.number().int().positive().optional().describe("First line of a multi-line range (DC 9.2+)"),
  start_line_type: LineTypeSchema.optional().describe("Diff segment of start_line; defaults to line_type"),
  suggestion: z.string().optional().describe("Replacement code for the anchored line(s), sent as a suggestion block"),
  severity: z.enum(["NORMAL", "BLOCKER"]).optional().describe("BLOCKER creates a task"),
  pending: z.boolean().optional().describe("Add to your draft review; publish with submit_review"),
});

export const ManageCommentInputSchema = z.object({
  project: ProjectInput,
  repository: RepositoryInput,
  pull_request_id: PullRequestIdInput,
  comment_id: z.number().int().positive(),
  action: z.enum([
    "edit",
    "delete",
    "resolve_thread",
    "reopen_thread",
    "resolve_task",
    "reopen_task",
    "apply_suggestion",
    "react",
    "unreact",
  ]),
  text: z.string().min(1).optional().describe("New text; edit only"),
  emoticon: z.string().min(1).optional().describe("Reaction name, e.g. thumbsup; react and unreact only"),
  suggestion_index: z.number().int().min(0).default(0).describe("Which suggestion block to apply"),
  commit_message: z.string().optional().describe("Commit message; apply_suggestion only"),
});

export const SubmitReviewInputSchema = z.object({
  project: ProjectInput,
  repository: RepositoryInput,
  pull_request_id: PullRequestIdInput,
  action: z.enum(["publish", "discard"]).default("publish"),
  status: z.enum(["approved", "needs_work", "unapproved"]).optional().describe("Your review status; publish only"),
  comment: z.string().optional().describe("Overall review comment; publish only"),
});

const TruncateInput = z
  .boolean()
  .optional()
  .describe(
    "Cap the result at ~6,000 tokens (default true). Set false only when the result goes straight to a file, not into the conversation.",
  );

export const SearchInputSchema = z.object({
  code: z.string().min(1).describe("JavaScript async arrow function to search the OpenAPI spec"),
  truncate: TruncateInput,
});

export const ExecuteInputSchema = z.object({
  code: z.string().min(1).describe("JavaScript async arrow function to execute"),
  truncate: TruncateInput,
});
