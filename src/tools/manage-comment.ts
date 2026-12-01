import type { ManageCommentInput } from "$types";
import { pullRequestPath, segment, type BitbucketClient } from "$client/bitbucket.js";
import { CommentSchema, VersionSchema } from "$schema";

function required<T>(value: T | undefined, field: string, action: string): T {
  if (value === undefined) throw new Error(`${field} is required for ${action}`);
  return value;
}

export function createManageCommentHandler(client: BitbucketClient) {
  return async (input: ManageCommentInput) => {
    const base = pullRequestPath(input.project, input.repository, input.pull_request_id);
    const path = `${base}/comments/${segment(input.comment_id)}`;
    const loadComment = async () => VersionSchema.parse(await client.request({ method: "GET", path }));
    const update = async (changes: Record<string, unknown>) =>
      CommentSchema.parse(
        await client.withFreshVersion(loadComment, ({ version }) =>
          client.request({ method: "PUT", path, body: { ...changes, version } }),
        ),
      );

    switch (input.action) {
      case "edit":
        return update({ text: required(input.text, "text", input.action) });
      case "resolve_thread":
        return update({ threadResolved: true });
      case "reopen_thread":
        return update({ threadResolved: false });
      case "resolve_task":
        return update({ state: "RESOLVED" });
      case "reopen_task":
        return update({ state: "OPEN" });
      case "delete":
        await client.withFreshVersion(loadComment, ({ version }) =>
          client.request({ method: "DELETE", path, query: { version } }),
        );
        return { deleted: input.comment_id };
      case "apply_suggestion": {
        // No stale-version retry: a suggestion must not land on code that changed after it was written.
        const [comment, pr] = await Promise.all([
          loadComment(),
          client.request({ method: "GET", path: base }).then((body) => VersionSchema.parse(body)),
        ]);
        await client.request({
          method: "POST",
          path: `${path}/apply-suggestion`,
          body: {
            commentVersion: comment.version,
            pullRequestVersion: pr.version,
            suggestionIndex: input.suggestion_index,
            commitMessage: input.commit_message,
          },
        });
        return { applied: input.comment_id, suggestion_index: input.suggestion_index };
      }
      case "react":
      case "unreact": {
        const emoticon = segment(required(input.emoticon, "emoticon", input.action));
        await client.request({
          method: input.action === "react" ? "PUT" : "DELETE",
          path: `/rest/comment-likes/latest/projects/${segment(input.project)}/repos/${segment(input.repository)}/pull-requests/${segment(input.pull_request_id)}/comments/${segment(input.comment_id)}/reactions/${emoticon}`,
        });
        return { comment_id: input.comment_id, emoticon: input.emoticon, reacted: input.action === "react" };
      }
      default: {
        const unhandled: never = input.action;
        throw new Error(`Unknown action ${String(unhandled)}`);
      }
    }
  };
}
