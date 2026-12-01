import type { UpdatePullRequestInput } from "$types";
import { pullRequestPath, type BitbucketClient } from "$client/bitbucket.js";
import { PullRequestEditableSchema, PullRequestSchema } from "$schema";
import { branchRef } from "$tools/create-pull-request.js";

export function createUpdatePullRequestHandler(client: BitbucketClient) {
  return async (input: UpdatePullRequestInput) => {
    const path = pullRequestPath(input.project, input.repository, input.pull_request_id);
    const body = await client.withFreshVersion(
      async () => PullRequestEditableSchema.parse(await client.request({ method: "GET", path })),
      (current) =>
        client.request({
          method: "PUT",
          path,
          body: {
            version: current.version,
            title: input.title ?? current.title,
            description: input.description ?? current.description ?? undefined,
            draft: input.draft,
            toRef:
              input.target_branch === undefined
                ? undefined
                : branchRef(input.target_branch, input.project, input.repository),
            reviewers: (input.reviewers ?? current.reviewers.map(({ user }) => user.name)).map((name) => ({
              user: { name },
            })),
          },
        }),
    );
    return PullRequestSchema.parse(body);
  };
}
