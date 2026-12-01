import type { DiffFile, GetPullRequestDiffInput } from "$types";
import { filePath, pullRequestPath, type BitbucketClient } from "$client/bitbucket.js";
import { MAX_DIFF_CHARS } from "$constants";

const SIDE_PREFIX = /^(?:src:\/\/|dst:\/\/|a\/|b\/)/u;

function diffPath(raw: string): string | undefined {
  const path = raw.replace(/\t.*$/u, "").replace(/^"(.*)"$/u, "$1");
  return path === "/dev/null" ? undefined : path.replace(SIDE_PREFIX, "");
}

function headerPaths(line: string): { from: string | undefined; to: string | undefined } {
  const rest = line.slice("diff --git ".length);
  const dst = rest.search(/ "?dst:\/\//u);
  const split = dst === -1 ? rest.search(/ "?b\//u) : dst;
  if (split === -1) return { from: undefined, to: undefined };
  return { from: diffPath(rest.slice(0, split)), to: diffPath(rest.slice(split + 1)) };
}

export function summarizeDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | undefined;
  let from: string | undefined;
  let inHunk = false;

  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const paths = headerPaths(line);
      from = paths.from;
      file = { path: paths.to ?? paths.from ?? "", added: 0, removed: 0 };
      files.push(file);
      inHunk = false;
      continue;
    }
    if (!file) continue;
    if (line.startsWith("@@")) {
      inHunk = true;
    } else if (inHunk && line.startsWith("+")) {
      file.added++;
    } else if (inHunk && line.startsWith("-")) {
      file.removed++;
    } else if (inHunk) {
      continue;
    } else if (line.startsWith("--- ")) {
      from = diffPath(line.slice(4));
      if (from === undefined) file.status = "added";
    } else if (line.startsWith("+++ ")) {
      const to = diffPath(line.slice(4));
      if (to === undefined) {
        file.status = "deleted";
        file.path = from ?? file.path;
      } else {
        file.path = to;
      }
    } else if (line.startsWith("rename from ")) {
      from = line.slice("rename from ".length);
    } else if (line.startsWith("rename to ")) {
      file.path = line.slice("rename to ".length);
    } else if (line.startsWith("new file mode")) {
      file.status = "added";
    } else if (line.startsWith("deleted file mode")) {
      file.status = "deleted";
    } else if (line.startsWith("Binary files ") || line === "GIT binary patch") {
      file.status = "binary";
    }
    if (!inHunk && from !== undefined && from !== file.path && file.status === undefined) {
      file.status = "renamed";
      file.from = from;
    }
  }
  return files;
}

export function createGetPullRequestDiffHandler(client: BitbucketClient) {
  return async (input: GetPullRequestDiffInput) => {
    const base = pullRequestPath(input.project, input.repository, input.pull_request_id);
    const file = input.path === "" ? undefined : input.path;
    const diff = await client.request({
      method: "GET",
      path: file === undefined ? `${base}.diff` : `${base}/diff/${filePath(file)}`,
      query: {
        contextLines: input.context_lines,
        whitespace: input.ignore_whitespace === true ? "ignore-all" : undefined,
      },
      accept: "text/plain",
    });
    if (diff === undefined) return "";
    if (typeof diff !== "string") throw new TypeError("Expected a text/plain diff from Bitbucket");
    if (file !== undefined || input.full || diff.length <= MAX_DIFF_CHARS) return diff;
    return {
      truncated: true,
      files: summarizeDiff(diff),
      hint: `Diff is ${diff.length} chars; call again with path for one file, or full: true for everything`,
    };
  };
}
