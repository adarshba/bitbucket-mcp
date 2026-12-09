import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BitbucketClient } from "$client/bitbucket.js";
import { loadConfig } from "$config/loader.js";
import { createUploadAttachmentHandler } from "$tools/upload-attachment.js";

let reply: unknown;
const mock = createServer((req, res) => {
  req.resume();
  res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify(reply));
});
const dir = mkdtempSync(join(tmpdir(), "upload-attachment-"));
const file = join(dir, "shot.png");
let upload: ReturnType<typeof createUploadAttachmentHandler>;

beforeAll(async () => {
  writeFileSync(file, "png bytes");
  await once(mock.listen(0, "127.0.0.1"), "listening");
  const address: AddressInfo | string | null = mock.address();
  if (address === null || typeof address === "string") throw new Error("Mock server has no port");
  const { config } = loadConfig({ BITBUCKET_BASE_URL: `http://127.0.0.1:${address.port}`, BITBUCKET_TOKEN: "t" });
  upload = createUploadAttachmentHandler(new BitbucketClient(config));
});

afterAll(() => {
  mock.close();
  rmSync(dir, { recursive: true, force: true });
});

function failureOf(promise: Promise<unknown>): Promise<string> {
  return promise.then(() => "", String);
}

const target = { project: "PROJ", repository: "app" };

describe("upload_attachment", () => {
  test("rejects a relative path before any request", async () => {
    expect(await failureOf(upload({ ...target, path: "shot.png" }))).toContain("path must be absolute: shot.png");
  });

  test("reports a missing file", async () => {
    expect(await failureOf(upload({ ...target, path: join(dir, "missing.png") }))).toContain("missing.png");
  });

  test("rejects a directory instead of failing mid-upload", async () => {
    expect(await failureOf(upload({ ...target, path: dir }))).toContain(`path must be a file: ${dir}`);
  });

  test("reads the attachments list Bitbucket returns", async () => {
    reply = {
      attachments: [
        { id: "149842", url: "https://bb/a/149842", links: { attachment: { href: "attachment:838/149842" } } },
      ],
    };
    expect(await upload({ ...target, path: file })).toEqual({ id: "149842", link: "attachment:838/149842" });
  });

  test("reads the single attachment the spec documents", async () => {
    reply = { id: 5, name: "shot.png", url: "attachment:12/5" };
    expect(await upload({ ...target, path: file })).toEqual({ id: "5", link: "attachment:12/5" });
  });

  test("rejects a response with no attachment", async () => {
    reply = { attachments: [] };
    expect(await failureOf(upload({ ...target, path: file }))).not.toBe("");
  });
});
