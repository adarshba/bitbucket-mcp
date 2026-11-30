import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";
import { DcClient } from "$client/dc.js";
import { createExecuteHandler } from "$code/execute.js";
import { createSearchHandler } from "$code/search.js";
import { BITBUCKET_TYPES, MAX_REQUESTS_PER_EXECUTE, MAX_RESPONSE_BYTES, PROGRAM_NAME, SPEC_TYPES } from "$constants";
import {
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
import { createAddCommentHandler } from "$tools/add-comment.js";
import { createCreatePullRequestHandler } from "$tools/create-pull-request.js";
import { createGetPullRequestDiffHandler } from "$tools/get-pull-request-diff.js";
import { createGetPullRequestHandler } from "$tools/get-pull-request.js";
import { createListPullRequestsHandler } from "$tools/list-pull-requests.js";
import { createManageCommentHandler } from "$tools/manage-comment.js";
import { createMergePullRequestHandler } from "$tools/merge-pull-request.js";
import { createSubmitReviewHandler } from "$tools/submit-review.js";
import { createUpdatePullRequestHandler } from "$tools/update-pull-request.js";
import type { ResolvedConfig, Tool } from "$types";

const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: true };
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
const DESTRUCTIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

function safeSerialize(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (Buffer.byteLength(text, "utf-8") > MAX_RESPONSE_BYTES) {
    return JSON.stringify({
      error: "Response too large to serialize",
      hint: "Narrow the request: a path filter, a smaller limit, or truncate left on.",
    });
  }
  return text;
}

function tool<S extends z.ZodObject>(
  description: string,
  inputSchema: S,
  annotations: ToolAnnotations,
  handler: (input: z.infer<S>) => Promise<unknown>,
): Tool {
  return { description, inputSchema, annotations, call: (args) => handler(inputSchema.parse(args)) };
}

function register(server: McpServer, name: string, { description, inputSchema, annotations, call }: Tool): void {
  server.registerTool(name, { description, inputSchema, annotations }, async (args) => ({
    content: [{ type: "text", text: safeSerialize(await call(args)) }],
  }));
}

export function createServer(config: ResolvedConfig): McpServer {
  const server = new McpServer({
    name: PROGRAM_NAME,
    version: config.version,
  });

  const client = new DcClient(config);

  const reads: Record<string, Tool> = {
    get_pull_request: tool(
      "Get a pull request with reviewers, merge checks, auto-merge state, open tasks, comment threads " +
        "and your pending review comments.",
      GetPullRequestInputSchema,
      READ,
      createGetPullRequestHandler(client),
    ),
    list_pull_requests: tool(
      "List pull requests in a repository, or across all repositories on your dashboard when project and repository are omitted.",
      ListPullRequestsInputSchema,
      READ,
      createListPullRequestsHandler(client),
    ),
    get_pull_request_diff: tool(
      "Get a pull request's unified diff as raw text, optionally for one file.",
      GetPullRequestDiffInputSchema,
      READ,
      createGetPullRequestDiffHandler(client),
    ),
  };

  const writes: Record<string, Tool> = {
    create_pull_request: tool(
      "Create a pull request, optionally as a draft.",
      CreatePullRequestInputSchema,
      WRITE,
      createCreatePullRequestHandler(client),
    ),
    update_pull_request: tool(
      "Update a pull request's title, description, target branch, reviewers or draft state. Omitted fields are kept.",
      UpdatePullRequestInputSchema,
      WRITE,
      createUpdatePullRequestHandler(client),
    ),
    merge_pull_request: tool(
      "Merge a pull request now, or with auto_merge once its merge checks pass.",
      MergePullRequestInputSchema,
      DESTRUCTIVE,
      createMergePullRequestHandler(client),
    ),
    add_comment: tool(
      "Comment on a pull request: general, reply (parent_id), file (path), inline (path, line, line_type) " +
        "or a multi-line range (start_line, DC 9.2+). Optional suggestion block, BLOCKER task, or pending draft-review comment.",
      AddCommentInputSchema,
      WRITE,
      createAddCommentHandler(client),
    ),
    manage_comment: tool(
      "Edit, delete, resolve or reopen a thread or task, apply a suggestion, or add or remove a reaction on a pull request comment.",
      ManageCommentInputSchema,
      DESTRUCTIVE,
      createManageCommentHandler(client),
    ),
    submit_review: tool(
      "Publish your pending review comments with an optional status (approved, needs_work, unapproved) and summary comment, " +
        "or discard them.",
      SubmitReviewInputSchema,
      DESTRUCTIVE,
      createSubmitReviewHandler(client),
    ),
  };

  const code: Record<string, Tool> = {
    search: tool(
      `Search the Bitbucket Data Center REST API spec. $refs are resolved inline; paths start with /rest/ and are ready for execute.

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
      SearchInputSchema,
      { readOnlyHint: true, openWorldHint: false },
      createSearchHandler(config.codeTimeout),
    ),
    execute: tool(
      `Execute JavaScript that calls the Bitbucket Data Center REST API through bitbucket.request(). Use search first to find endpoints.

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
      ExecuteInputSchema,
      config.readOnly ? READ : DESTRUCTIVE,
      createExecuteHandler(client, config.codeTimeout, config.readOnly),
    ),
  };

  const curated = config.readOnly ? reads : { ...reads, ...writes };
  const selected = {
    all: { ...curated, ...code },
    curated,
    code,
  }[config.tools];

  for (const [name, entry] of Object.entries(selected)) {
    register(server, name, entry);
  }

  return server;
}
