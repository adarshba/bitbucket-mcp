import { McpServer, type CallToolResult, type ToolAnnotations } from "@modelcontextprotocol/server";
import { atLeast, BitbucketClient } from "$client/bitbucket.js";
import { createExecuteHandler } from "$code/execute.js";
import { createSearchHandler } from "$code/search.js";
import {
  ATTACHMENT_MIN_VERSION,
  BITBUCKET_TYPES,
  CODE_INSTRUCTIONS,
  MAX_REQUESTS_PER_EXECUTE,
  MAX_RESPONSE_BYTES,
  PROGRAM_NAME,
  READ_INSTRUCTIONS,
  RESPONSE_TOO_LARGE,
  SPEC_TYPES,
  WRITE_INSTRUCTIONS,
} from "$constants";
import {
  AddCommentInputSchema,
  CommentOutputSchema,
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
} from "$schema";
import { createAddCommentHandler } from "$tools/add-comment.js";
import { createCreatePullRequestHandler } from "$tools/create-pull-request.js";
import { createGetPullRequestDiffHandler } from "$tools/get-pull-request-diff.js";
import { createGetPullRequestHandler } from "$tools/get-pull-request.js";
import { createListPullRequestsHandler } from "$tools/list-pull-requests.js";
import { createManageCommentHandler } from "$tools/manage-comment.js";
import { createMergePullRequestHandler } from "$tools/merge-pull-request.js";
import { createSubmitReviewHandler } from "$tools/submit-review.js";
import { createUpdatePullRequestHandler } from "$tools/update-pull-request.js";
import { createUploadAttachmentHandler } from "$tools/upload-attachment.js";
import type { ResolvedConfig } from "$types";

const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: true };
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
const DESTRUCTIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

function text(output: unknown): CallToolResult {
  const serialized = typeof output === "string" ? output : JSON.stringify(output);
  return Buffer.byteLength(serialized, "utf-8") > MAX_RESPONSE_BYTES
    ? { content: [{ type: "text", text: RESPONSE_TOO_LARGE }], isError: true }
    : { content: [{ type: "text", text: serialized }] };
}

function structured(output: object): CallToolResult {
  const result = text(output);
  return result.isError === true ? result : { ...result, structuredContent: output };
}

export async function createServer(config: ResolvedConfig): Promise<McpServer> {
  const curated = config.tools !== "code";
  const writable = curated && !config.readOnly;
  const code = config.tools !== "curated";
  const review = writable ? `${READ_INSTRUCTIONS} ${WRITE_INSTRUCTIONS}` : READ_INSTRUCTIONS;
  const instructions = [curated ? review : undefined, code ? CODE_INSTRUCTIONS : undefined].filter(Boolean).join(" ");

  const server = new McpServer({ name: PROGRAM_NAME, version: config.version }, { instructions });
  const client = new BitbucketClient(config);
  const uploads =
    writable &&
    (await client.version().then(
      (version) => atLeast(version, ATTACHMENT_MIN_VERSION),
      () => true,
    ));

  if (curated) {
    const getPullRequest = createGetPullRequestHandler(client);
    server.registerTool(
      "get_pull_request",
      {
        title: "Get pull request",
        description:
          "Get a pull request with reviewers, merge checks, auto-merge state, open tasks, comment threads " +
          "and your pending review comments.",
        inputSchema: GetPullRequestInputSchema,
        outputSchema: GetPullRequestOutputSchema,
        annotations: READ,
      },
      async (input) => structured(await getPullRequest(input)),
    );

    const listPullRequests = createListPullRequestsHandler(client);
    server.registerTool(
      "list_pull_requests",
      {
        title: "List pull requests",
        description:
          "List pull requests in a repository, or across all repositories on your dashboard when project and repository are omitted.",
        inputSchema: ListPullRequestsInputSchema,
        outputSchema: ListPullRequestsOutputSchema,
        annotations: READ,
      },
      async (input) => structured(await listPullRequests(input)),
    );

    const getPullRequestDiff = createGetPullRequestDiffHandler(client);
    server.registerTool(
      "get_pull_request_diff",
      {
        title: "Get pull request diff",
        description: "Get a pull request's unified diff as raw text, optionally for one file.",
        inputSchema: GetPullRequestDiffInputSchema,
        annotations: READ,
      },
      async (input) => text(await getPullRequestDiff(input)),
    );
  }

  if (writable) {
    const createPullRequest = createCreatePullRequestHandler(client);
    server.registerTool(
      "create_pull_request",
      {
        title: "Create pull request",
        description: "Create a pull request, optionally as a draft.",
        inputSchema: CreatePullRequestInputSchema,
        outputSchema: PullRequestOutputSchema,
        annotations: WRITE,
      },
      async (input) => structured(await createPullRequest(input)),
    );

    const updatePullRequest = createUpdatePullRequestHandler(client);
    server.registerTool(
      "update_pull_request",
      {
        title: "Update pull request",
        description:
          "Update a pull request's title, description, target branch, reviewers or draft state. Omitted fields are kept.",
        inputSchema: UpdatePullRequestInputSchema,
        outputSchema: PullRequestOutputSchema,
        annotations: WRITE,
      },
      async (input) => structured(await updatePullRequest(input)),
    );

    const mergePullRequest = createMergePullRequestHandler(client);
    server.registerTool(
      "merge_pull_request",
      {
        title: "Merge pull request",
        description: "Merge a pull request now, or with auto_merge once its merge checks pass.",
        inputSchema: MergePullRequestInputSchema,
        outputSchema: MergePullRequestOutputSchema,
        annotations: DESTRUCTIVE,
      },
      async (input) => structured(await mergePullRequest(input)),
    );

    const addComment = createAddCommentHandler(client);
    server.registerTool(
      "add_comment",
      {
        title: "Add comment",
        description:
          "Comment on a pull request: general, reply (parent_id), file (path), inline (path, line, line_type) " +
          "or a multi-line range (start_line, DC 9.2+). Optional suggestion block, BLOCKER task, or pending draft-review comment.",
        inputSchema: AddCommentInputSchema,
        outputSchema: CommentOutputSchema,
        annotations: WRITE,
      },
      async (input) => structured(await addComment(input)),
    );

    const manageComment = createManageCommentHandler(client);
    server.registerTool(
      "manage_comment",
      {
        title: "Manage comment",
        description:
          "Edit, delete, resolve or reopen a thread or task, apply a suggestion, or add or remove a reaction on a pull request comment.",
        inputSchema: ManageCommentInputSchema,
        annotations: DESTRUCTIVE,
      },
      async (input) => text(await manageComment(input)),
    );

    if (uploads) {
      const uploadAttachment = createUploadAttachmentHandler(client);
      server.registerTool(
        "upload_attachment",
        {
          title: "Upload attachment",
          description:
            "Upload a local file (image, video or any other) to a repository. " +
            "Returns the attachment link to use in pull request descriptions and comments (Data Center 10.5+).",
          inputSchema: UploadAttachmentInputSchema,
          // No outputSchema: behind prompt_security_mcp it replaces a failed call's text with "outputSchema defined but no structured output returned".
          annotations: WRITE,
        },
        async (input) => structured(await uploadAttachment(input)),
      );
    }

    const submitReview = createSubmitReviewHandler(client);
    server.registerTool(
      "submit_review",
      {
        title: "Submit review",
        description:
          "Publish your pending review comments with an optional status (approved, needs_work, unapproved) and summary comment, " +
          "or discard them.",
        inputSchema: SubmitReviewInputSchema,
        annotations: DESTRUCTIVE,
      },
      async (input) => text(await submitReview(input)),
    );
  }

  if (code) {
    const search = createSearchHandler(config.codeTimeout);
    server.registerTool(
      "search",
      {
        title: "Search the REST API spec",
        description: `Search the Bitbucket Data Center REST API spec. $refs are resolved inline; paths start with /rest/ and are ready for execute.

Types:
${SPEC_TYPES}
Your code must be an async arrow function that returns the result.

Examples:

// Find endpoints by keyword
async () => {
  const results = [];
  for (const [path, methods] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(methods)) {
      if (path.includes("/branches") || op.summary?.toLowerCase().includes("branch")) {
        results.push({ method: method.toUpperCase(), path, summary: op.summary });
      }
    }
  }
  return results;
}

// Get the request body schema for adding a pull request comment
async () => spec.paths["/rest/api/latest/projects/{projectKey}/repos/{repositorySlug}/pull-requests/{pullRequestId}/comments"]?.post?.requestBody

// Get an endpoint's query parameters
async () => spec.paths["/rest/api/latest/projects/{projectKey}/repos/{repositorySlug}/commits"]?.get?.parameters`,
        inputSchema: SearchInputSchema,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async (input) => text(await search(input)),
    );

    const execute = createExecuteHandler(client, config.codeTimeout, config.readOnly);
    server.registerTool(
      "execute",
      {
        title: "Execute REST API code",
        description: `Execute JavaScript that calls the Bitbucket Data Center REST API through bitbucket.request(). Use search first to find endpoints.

Available in your code:
${BITBUCKET_TYPES}
Your code must be an async arrow function that returns the result. console output is returned in logs.
A failed request throws an Error naming the method, path, HTTP status and Bitbucket's message.
Limits: ${config.codeTimeout / 1000} s, ${MAX_REQUESTS_PER_EXECUTE} requests per call. No fetch, require, process or timers.${
          config.readOnly ? "\nRead-only mode: only GET requests are allowed." : ""
        }

Example: branches matching a name, with their latest commit
async () => {
  const page = await bitbucket.request({
    method: "GET",
    path: "/rest/api/latest/projects/PROJ/repos/app/branches",
    query: { filterText: "release", limit: 50 },
  });
  return page.values.map((b) => ({ branch: b.displayId, commit: b.latestCommit }));
}`,
        inputSchema: ExecuteInputSchema,
        annotations: config.readOnly ? READ : DESTRUCTIVE,
      },
      async (input) => text(await execute(input)),
    );
  }

  return server;
}
