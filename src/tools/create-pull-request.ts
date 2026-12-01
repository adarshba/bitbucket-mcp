import type { CreatePullRequestInput } from "$types";
import { segment, type BitbucketClient } from "$client/bitbucket.js";
import { PullRequestSchema } from "$schema";

export function branchRef(branch: string, project: string, repository: string) {
  return {
    id: branch.startsWith("refs/") ? branch : `refs/heads/${branch}`,
    repository: { slug: repository, project: { key: project } },
  };
}

export function createCreatePullRequestHandler(client: BitbucketClient) {
  return async (input: CreatePullRequestInput) => {
    const body = await client.request({
      method: "POST",
      path: `/rest/api/latest/projects/${segment(input.project)}/repos/${segment(input.repository)}/pull-requests`,
      body: {
        title: input.title,
        description: input.description,
        draft: input.draft,
        fromRef: branchRef(
          input.source_branch,
          input.source_project ?? input.project,
          input.source_repository ?? input.repository,
        ),
        toRef: branchRef(input.target_branch, input.project, input.repository),
        reviewers: input.reviewers?.map((name) => ({ user: { name } })),
      },
    });
    return PullRequestSchema.parse(body);
  };
}
