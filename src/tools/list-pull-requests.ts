import type { ListPullRequestsInput, ListPullRequestsOutput } from "$types";
import { segment, type BitbucketClient } from "$client/bitbucket.js";
import { PullRequestPageSchema } from "$schema";

function request(input: ListPullRequestsInput) {
  const paging = { start: input.start, limit: input.limit };
  const state = input.state === "ALL" ? undefined : input.state;

  const project = input.project === "" ? undefined : input.project;
  const repository = input.repository === "" ? undefined : input.repository;

  if (project !== undefined && repository !== undefined) {
    if (input.role !== undefined) throw new Error("role applies to the dashboard listing; omit project and repository");
    return {
      path: `/rest/api/latest/projects/${segment(project)}/repos/${segment(repository)}/pull-requests`,
      query: { ...paging, state: input.state, draft: input.draft, filterText: input.filter_text, order: "NEWEST" },
    };
  }
  if (project !== undefined || repository !== undefined) {
    throw new Error("Pass both project and repository, or neither for your dashboard");
  }
  if (input.draft !== undefined || (input.filter_text !== undefined && input.filter_text !== "")) {
    throw new Error("draft and filter_text need project and repository; the dashboard does not support them");
  }
  return {
    path: "/rest/api/latest/dashboard/pull-requests",
    query: { ...paging, state, role: input.role, order: "NEWEST" },
  };
}

export function createListPullRequestsHandler(client: BitbucketClient) {
  return async (input: ListPullRequestsInput): Promise<ListPullRequestsOutput> => {
    const { path, query } = request(input);
    const page = PullRequestPageSchema.parse(await client.request({ method: "GET", path, query }));
    return {
      pull_requests: page.values.map((pr) => ({ ...pr, description: undefined })),
      next_start: page.isLastPage ? undefined : (page.nextPageStart ?? undefined),
    };
  };
}
