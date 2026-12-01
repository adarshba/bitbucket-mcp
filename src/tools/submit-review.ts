import type { SubmitReviewInput } from "$types";
import { pullRequestPath, type BitbucketClient } from "$client/bitbucket.js";
import { PullRequestEditableSchema } from "$schema";

export function createSubmitReviewHandler(client: BitbucketClient) {
  return async (input: SubmitReviewInput) => {
    const base = pullRequestPath(input.project, input.repository, input.pull_request_id);
    if (input.action === "discard") {
      if (input.status !== undefined || input.comment !== undefined)
        throw new Error("status and comment apply to publish only");
      await client.request({ method: "DELETE", path: `${base}/review` });
      return { discarded: true };
    }

    await client.withFreshVersion(
      async () => PullRequestEditableSchema.parse(await client.request({ method: "GET", path: base })),
      (pr) =>
        client.request({
          method: "PUT",
          path: `${base}/review`,
          query: { version: pr.version },
          body: {
            commentText: input.comment,
            lastReviewedCommit: pr.fromRef.latestCommit ?? undefined,
            participantStatus: input.status,
          },
        }),
    );
    return { published: true, status: input.status };
  };
}
