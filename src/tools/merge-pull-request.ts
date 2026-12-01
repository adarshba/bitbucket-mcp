import type { MergePullRequestInput, MergePullRequestOutput } from "$types";
import { pullRequestPath, type BitbucketClient } from "$client/bitbucket.js";
import { VersionSchema, PullRequestSchema } from "$schema";

export function createMergePullRequestHandler(client: BitbucketClient) {
  return async (input: MergePullRequestInput): Promise<MergePullRequestOutput> => {
    const path = pullRequestPath(input.project, input.repository, input.pull_request_id);
    const body = await client.withFreshVersion(
      async () => VersionSchema.parse(await client.request({ method: "GET", path })),
      ({ version }) =>
        client.request({
          method: "POST",
          path: `${path}/merge`,
          query: { version },
          body: { version, message: input.message, strategyId: input.strategy, autoMerge: input.auto_merge },
        }),
    );
    const pr = PullRequestSchema.parse(body);
    return input.auto_merge === true && pr.state === "OPEN" ? { ...pr, auto_merge: "requested" } : pr;
  };
}
