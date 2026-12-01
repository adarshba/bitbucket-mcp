import type { GetPullRequestInput, GetPullRequestOutput } from "$types";
import { BitbucketError, pullRequestPath, type BitbucketClient } from "$client/bitbucket.js";
import { PAGE_LIMIT } from "$constants";
import {
  AutoMergeSchema,
  CommentPageSchema,
  CommentThreadsSchema,
  MergeabilitySchema,
  PullRequestEditableSchema,
  PullRequestSchema,
} from "$schema";

function settle<T>(promise: Promise<T>): Promise<T | { error: string }> {
  return promise.catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }));
}

export function createGetPullRequestHandler(client: BitbucketClient) {
  return async (input: GetPullRequestInput): Promise<GetPullRequestOutput> => {
    const base = pullRequestPath(input.project, input.repository, input.pull_request_id);
    const get = (path: string, query?: Record<string, string | number>) =>
      client.request({ method: "GET", path: `${base}${path}`, query });

    const raw = await get("");
    const pr = PullRequestSchema.parse(raw);
    const { reviewers } = PullRequestEditableSchema.parse(raw);
    const open = pr.state === "OPEN";
    const [merge, autoMerge, tasks, comments, pending] = await Promise.all([
      open ? settle(get("/merge").then((body) => MergeabilitySchema.parse(body))) : undefined,
      open
        ? settle(
            get("/auto-merge").then(
              (auto) => (auto === undefined ? undefined : AutoMergeSchema.parse(auto)),
              (err: unknown) => {
                if (err instanceof BitbucketError && err.status === 404) return undefined;
                throw err;
              },
            ),
          )
        : undefined,
      settle(
        get("/blocker-comments", { state: "OPEN", limit: PAGE_LIMIT }).then((body) => CommentPageSchema.parse(body)),
      ),
      settle(get("/activities", { limit: PAGE_LIMIT }).then((body) => CommentThreadsSchema.parse(body))),
      settle(get("/review", { limit: PAGE_LIMIT }).then((body) => CommentPageSchema.parse(body))),
    ]);

    const me = client.username;
    const mine = reviewers.find(({ user }) => me !== undefined && (user.name === me || user.slug === me));

    return {
      ...pr,
      my_status: mine?.status,
      merge,
      auto_merge: autoMerge,
      open_tasks: "error" in tasks ? tasks : tasks.values,
      comment_threads: "error" in comments ? comments : comments.threads,
      more_comments: "error" in comments || comments.isLastPage ? undefined : true,
      pending_review_comments: "error" in pending ? pending : pending.values,
    };
  };
}
