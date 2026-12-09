import { openAsBlob } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import type { UploadAttachmentInput, UploadAttachmentOutput } from "$types";
import { segment, type BitbucketClient } from "$client/bitbucket.js";
import { AttachmentUploadSchema } from "$schema";

export function createUploadAttachmentHandler(client: BitbucketClient) {
  return async (input: UploadAttachmentInput): Promise<UploadAttachmentOutput> => {
    if (!isAbsolute(input.path)) throw new Error(`path must be absolute: ${input.path}`);
    if (!(await stat(input.path)).isFile()) throw new Error(`path must be a file: ${input.path}`);
    const body = new FormData();
    body.set("file", await openAsBlob(input.path), basename(input.path));
    const response = await client.request({
      method: "POST",
      path: `/rest/api/latest/projects/${segment(input.project)}/repos/${segment(input.repository)}/attachments`,
      body,
    });
    return AttachmentUploadSchema.parse(response);
  };
}
