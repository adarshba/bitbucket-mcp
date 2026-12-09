export const PROGRAM_NAME = "bitbucket-mcp";

const SPEC_VERSION = "10.5";
export const SPEC_SOURCE_URL = `https://dac-static.atlassian.com/server/bitbucket/${SPEC_VERSION}.swagger.v3.json`;
export const SPEC_REQUEST_DEPTH = 6;
export const SPEC_RESPONSE_DEPTH = 3;

export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_CODE_TIMEOUT_MS = 30_000;

export const MAX_ATTEMPTS = 3;
export const RETRY_BASE_DELAY_MS = 500;
export const RETRY_MAX_DELAY_MS = 10_000;
export const RETRYABLE_GET_STATUSES: ReadonlySet<number> = new Set([429, 502, 503, 504]);
export const MAX_ERROR_DETAIL_CHARS = 300;

export const MULTILINE_MIN_VERSION = "9.2";
export const ATTACHMENT_MIN_VERSION = "10.5";
export const PAGE_LIMIT = 100;
export const LIST_PAGE_LIMIT = 25;

export const MAX_RESPONSE_BYTES = 1024 * 1024;
export const RESPONSE_TOO_LARGE = JSON.stringify({
  error: "Response too large to serialize",
  hint: "Narrow the request: a path filter, a smaller limit, or truncate left on.",
});
export const CHARS_PER_TOKEN = 4;
export const MAX_RESULT_TOKENS = 6000;
export const TRUNCATION_MARKER = "--- TRUNCATED ---";
export const MAX_DIFF_CHARS = MAX_RESULT_TOKENS * CHARS_PER_TOKEN;

export const READ_INSTRUCTIONS =
  "Review a pull request with get_pull_request, then get_pull_request_diff; " +
  "when the diff comes back as a per-file summary, fetch the files you need with path.";
export const WRITE_INSTRUCTIONS =
  "Queue review comments with add_comment and pending: true, then publish them with your status in one submit_review call.";
export const CODE_INSTRUCTIONS = "Find Bitbucket REST endpoints with search, then call them with execute.";

export const SANDBOX_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;
export const SANDBOX_STACK_SIZE_BYTES = 1024 * 1024;
export const MAX_REQUESTS_PER_EXECUTE = 50;
export const MAX_LOG_LINES = 1000;
export const MAX_LOG_CHARS = 2000;

export const SPEC_TYPES = `
type Schema = {
  type?: string;
  enum?: unknown[];
  required?: string[];
  readOnly?: boolean;
  description?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  ref?: string; // a named schema not expanded here (cycle or depth limit)
};

type Operation = {
  summary?: string;
  description?: string;
  tags?: string[];
  parameters?: Array<{ name: string; in: "path" | "query" | "header"; required?: boolean; description?: string; schema: Schema }>;
  requestBody?: { required: boolean; content: Record<string, { schema: Schema }> };
  responses?: Record<string, { description?: string; content?: Record<string, { schema: Schema }> }>;
};

declare const spec: {
  version: string; // Bitbucket Data Center release the spec describes
  paths: Record<string, Partial<Record<"get" | "post" | "put" | "patch" | "delete", Operation>>>; // keys start with /rest/
};
`;

export const BITBUCKET_TYPES = `
type BitbucketRequest = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string; // starts with /rest/, e.g. /rest/api/latest/projects/PROJ/repos/app/branches
  query?: Record<string, string | number | boolean>;
  body?: unknown; // sent as JSON
  accept?: string; // defaults to application/json; use text/plain for raw diffs and file content
};

// Paged GET responses: { values: T[], size, limit, isLastPage, start, nextPageStart? }.
// Pass query { start: nextPageStart } for the next page. A failed request throws.
declare const bitbucket: {
  request<T = unknown>(request: BitbucketRequest): Promise<T>; // parsed JSON, text, or null for an empty body
};
`;
