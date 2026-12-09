import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { z } from "zod";
import { loadConfig } from "$config/loader.js";
import { createServer as createMcpServer } from "$server";

const TOKEN = "e2e-token";
const IN_PROCESS = "in-process";
const MODERN = "2026-07-28";
const ENTRY = new URL("../dist/index.js", import.meta.url).pathname;
const PR = "/rest/api/latest/projects/PROJ/repos/app/pull-requests/7";
const FILE_DIFF = {
  fromHash: "def456",
  toHash: "abc123",
  diffs: [
    {
      hunks: [
        {
          segments: [
            { type: "CONTEXT", lines: [{ source: 9, destination: 9, line: "a" }] },
            {
              type: "ADDED",
              lines: [10, 11, 12].map((destination) => ({ source: 10, destination, line: "b" })),
            },
          ],
        },
      ],
    },
  ],
};
const PR_8 = "/rest/api/latest/projects/PROJ/repos/app/pull-requests/8";
const DIFF =
  "diff --git src://src/app.ts dst://src/app.ts\n--- src://src/app.ts\n+++ dst://src/app.ts\n@@ -1,2 +1,3 @@\n line\n+added\n";
const LARGE_DIFF = DIFF.replace("+added\n", "+added\n".repeat(5000));

const ToolResultSchema = z.object({
  content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const BodySchema = z.record(z.string(), z.json());

type Recorded = {
  method: string;
  path: string;
  query: string;
  auth?: string | undefined;
  accept?: string | undefined;
  body?: string | undefined;
  contentType?: string | undefined;
  raw: Uint8Array<ArrayBuffer>;
};

const recorded: Recorded[] = [];
let prVersion = 3;
let serverVersion: string | undefined = "10.5.0";
let staleOnce = true;

function user(name: string) {
  return { name, slug: name, displayName: name.toUpperCase(), links: { self: [{ href: `https://bb/users/${name}` }] } };
}

function pullRequest(overrides: Record<string, z.infer<ReturnType<typeof z.json>>> = {}) {
  const repository = { slug: "app", project: { key: "PROJ" } };
  return {
    id: 7,
    version: prVersion,
    title: "Add feature",
    description: "Body",
    state: "OPEN",
    open: true,
    draft: false,
    author: { user: user("alice"), role: "AUTHOR", status: "UNAPPROVED", approved: false },
    fromRef: { id: "refs/heads/feature", displayId: "feature", latestCommit: "abc123", repository },
    toRef: { id: "refs/heads/main", displayId: "main", latestCommit: "def456", repository },
    reviewers: [{ user: user("jdoe"), role: "REVIEWER", status: "UNAPPROVED", approved: false }],
    createdDate: 1_700_000_000_000,
    updatedDate: 1_700_000_100_000,
    links: { self: [{ href: "https://bb/projects/PROJ/repos/app/pull-requests/7" }] },
    ...overrides,
  };
}

function comment(id: number, text: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    version: 1,
    text,
    author: user("bob"),
    createdDate: 1_700_000_000_000,
    updatedDate: 1_700_000_000_000,
    ...extra,
  };
}

function page(values: unknown[]) {
  return { values, size: values.length, limit: 25, start: 0, isLastPage: true };
}

function route(
  method: string,
  path: string,
  body: string,
  accept: string,
): { status: number; json?: unknown; text?: string } {
  const key = `${method} ${path}`;
  switch (key) {
    case "GET /rest/api/latest/application-properties":
      return serverVersion === undefined
        ? { status: 500, json: { errors: [{ message: "down" }] } }
        : { status: 200, json: { version: serverVersion, buildNumber: "10005000", displayName: "Bitbucket" } };
    case `GET ${PR}`:
      return { status: 200, json: pullRequest() };
    case `PUT ${PR}`:
      if (staleOnce) {
        staleOnce = false;
        prVersion++;
        return { status: 409, json: { errors: [{ message: "The pull request has been updated by someone else." }] } };
      }
      return { status: 200, json: pullRequest({ title: BodySchema.parse(JSON.parse(body))["title"] ?? null }) };
    case `GET ${PR}/merge`:
      return {
        status: 200,
        json: {
          canMerge: false,
          conflicted: false,
          outcome: "CLEAN",
          vetoes: [{ summaryMessage: "Not enough approvals", detailedMessage: "1 approval required" }],
        },
      };
    case `POST ${PR}/merge`:
      return { status: 200, json: pullRequest({ state: "MERGED", open: false }) };
    case `GET ${PR}/blocker-comments`:
      return { status: 200, json: page([comment(50, "Fix tests", { severity: "BLOCKER", state: "OPEN" })]) };
    case `GET ${PR}/activities`: {
      const reply = comment(61, "Done");
      const root = comment(60, "Rename this", {
        anchor: {
          path: "src/app.ts",
          line: 4,
          lineType: "ADDED",
          fileType: "TO",
          multilineSpan: { srcSpanStart: 1, srcSpanEnd: 2, dstSpanStart: 2, dstSpanEnd: 4 },
        },
        comments: [reply],
      });
      return {
        status: 200,
        json: page([
          { id: 2, action: "COMMENTED", commentAction: "ADDED", comment: reply },
          { id: 1, action: "COMMENTED", commentAction: "ADDED", comment: root },
          { id: 0, action: "OPENED" },
        ]),
      };
    }
    case `GET ${PR}/review`:
      return { status: 200, json: page([comment(70, "Draft note", { state: "PENDING", pending: true })]) };
    case `PUT ${PR}/review`:
      return { status: 200, json: { user: user("jdoe"), status: "APPROVED" } };
    case `DELETE ${PR}/review`:
      return { status: 204 };
    case `POST ${PR}/comments`:
      return { status: 201, json: comment(101, "", BodySchema.parse(JSON.parse(body))) };
    case `GET ${PR}/comments/101`:
      return { status: 200, json: comment(101, "Old") };
    case `PUT ${PR}/comments/101`:
      return { status: 200, json: comment(101, "Old", { ...BodySchema.parse(JSON.parse(body)), version: 2 }) };
    case `DELETE ${PR}/comments/101`:
    case `POST ${PR}/comments/101/apply-suggestion`:
    case "PUT /rest/comment-likes/latest/projects/PROJ/repos/app/pull-requests/7/comments/101/reactions/thumbsup":
    case "DELETE /rest/comment-likes/latest/projects/PROJ/repos/app/pull-requests/7/comments/101/reactions/thumbsup":
      return { status: 204 };
    case `GET ${PR}/diff/src/app.ts`:
      return accept.includes("json") ? { status: 200, json: FILE_DIFF } : { status: 200, text: DIFF };
    case `GET ${PR}.diff`:
      return { status: 200, text: DIFF };
    case `GET ${PR_8}`:
      return { status: 200, json: pullRequest({ id: 8 }) };
    case `GET ${PR_8}/merge`:
      return { status: 500, json: { errors: [{ message: "Merge check plugin crashed" }] } };
    case `GET ${PR_8}/auto-merge`:
      return { status: 200, json: { strategyId: "squash", toRefId: "refs/heads/main", createdDate: 0 } };
    case `GET ${PR_8}.diff`:
      return { status: 200, text: LARGE_DIFF };
    case "GET /rest/api/latest/projects/PROJ/repos/app/pull-requests":
    case "GET /rest/api/latest/dashboard/pull-requests":
      return { status: 200, json: page([pullRequest()]) };
    case "POST /rest/api/latest/projects/PROJ/repos/app/pull-requests":
      return { status: 201, json: pullRequest({ draft: true }) };
    case "POST /rest/api/latest/projects/PROJ/repos/app/attachments":
      return {
        status: 201,
        json: {
          attachments: [
            { id: "abc123", url: "https://mock/a/abc123", links: { attachment: { href: "attachment:12/abc123" } } },
          ],
        },
      };
    case "GET /rest/api/latest/projects/PROJ/repos/app/branches":
      return { status: 200, json: page([{ id: "refs/heads/release/1", displayId: "release/1", latestCommit: "aaa" }]) };
    default:
      return { status: 404, json: { errors: [{ message: `No route for ${key}` }] } };
  }
}

function handle(req: IncomingMessage, res: ServerResponse): void {
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  req.on("end", () => {
    const raw = Buffer.concat(chunks);
    const body = raw.toString();
    const url = new URL(req.url ?? "/", "http://mock");
    recorded.push({
      method: req.method ?? "",
      path: url.pathname,
      query: url.search,
      auth: req.headers.authorization,
      accept: req.headers.accept,
      body: body === "" ? undefined : body,
      contentType: req.headers["content-type"],
      raw: new Uint8Array(raw),
    });
    const reply = route(req.method ?? "", url.pathname, body, req.headers.accept ?? "");
    res.setHeader("x-arequestid", "req-1");
    res.setHeader("x-ausername", "jdoe");
    if (reply.text !== undefined) {
      res.writeHead(reply.status, { "content-type": "text/plain" }).end(reply.text);
    } else if (reply.json === undefined) {
      res.writeHead(reply.status).end();
    } else {
      res.writeHead(reply.status, { "content-type": "application/json;charset=UTF-8" }).end(JSON.stringify(reply.json));
    }
  });
}

const mock = createServer(handle);
let baseUrl = "";

beforeAll(async () => {
  await once(mock.listen(0, "127.0.0.1"), "listening");
  const address: AddressInfo | string | null = mock.address();
  if (address === null || typeof address === "string") throw new Error("Mock server has no port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(() => {
  mock.close();
});

async function connect(command: string, extra: Record<string, string> = {}, pin?: string): Promise<Client> {
  const env = { BITBUCKET_BASE_URL: baseUrl, BITBUCKET_TOKEN: TOKEN, ...extra };
  const client = new Client(
    { name: "e2e", version: "0.0.0" },
    pin === undefined ? {} : { versionNegotiation: { mode: { pin } } },
  );
  if (command === IN_PROCESS) {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await (await createMcpServer(loadConfig(env).config)).connect(serverSide);
    await client.connect(clientSide);
    return client;
  }
  await client.connect(
    new StdioClientTransport({
      command,
      args: [ENTRY],
      env: { PATH: process.env["PATH"] ?? "", ...env },
      stderr: "pipe",
    }),
  );
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<string> {
  const result = ToolResultSchema.parse(await client.callTool({ name, arguments: args }));
  const text = result.content.map((part) => part.text).join("");
  if (result.isError !== true) return text;
  throw new Error(text);
}

async function callJson(client: Client, name: string, args: Record<string, unknown>) {
  return BodySchema.parse(JSON.parse(await call(client, name, args)));
}

const target = { project: "PROJ", repository: "app", pull_request_id: 7 };

describe.each([
  ["dist/index.js under node", "node", undefined],
  ["dist/index.js under node on protocol 2026-07-28", "node", MODERN],
  ["dist/index.js under bun", process.execPath, undefined],
  ["the server in process", IN_PROCESS, undefined],
])("%s", (_, command, pin) => {
  let client: Client;

  beforeAll(async () => {
    prVersion = 3;
    staleOnce = true;
    recorded.length = 0;
    client = await connect(command, {}, pin);
  });

  afterAll(async () => {
    await client.close();
  });

  test("lists every tool with annotations", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).toSorted()).toEqual([
      "add_comment",
      "create_pull_request",
      "execute",
      "get_pull_request",
      "get_pull_request_diff",
      "list_pull_requests",
      "manage_comment",
      "merge_pull_request",
      "search",
      "submit_review",
      "update_pull_request",
      "upload_attachment",
    ]);
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    expect(byName.get("get_pull_request")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("merge_pull_request")?.annotations?.destructiveHint).toBe(true);
    expect(byName.get("execute")?.annotations?.destructiveHint).toBe(true);
    expect(byName.get("search")?.description).toContain("declare const spec");
    expect(byName.get("search")?.description).not.toContain("interface");
    expect(byName.get("merge_pull_request")?.title).toBe("Merge pull request");
    expect(
      tools
        .filter((tool) => tool.outputSchema !== undefined)
        .map((tool) => tool.name)
        .toSorted(),
    ).toEqual([
      "add_comment",
      "create_pull_request",
      "get_pull_request",
      "list_pull_requests",
      "merge_pull_request",
      "update_pull_request",
    ]);
  });

  test("negotiates the requested protocol era and sends instructions", () => {
    expect(client.getProtocolEra()).toBe(pin === undefined ? "legacy" : "modern");
    expect(client.getInstructions()).toContain("submit_review");
    expect(client.getInstructions()).toContain("search");
  });

  test("structured tools return structuredContent matching their text", async () => {
    const result = ToolResultSchema.parse(await client.callTool({ name: "get_pull_request", arguments: target }));
    expect(result.structuredContent).toEqual(JSON.parse(result.content[0]?.text ?? "null"));
    expect(result.structuredContent).toMatchObject({ id: 7, merge: { can_merge: false } });
    const diff = ToolResultSchema.parse(await client.callTool({ name: "get_pull_request_diff", arguments: target }));
    expect(diff.structuredContent).toBeUndefined();
  });

  test("get_pull_request merges every review signal", async () => {
    const pr = await callJson(client, "get_pull_request", target);
    expect(pr).toMatchObject({
      id: 7,
      title: "Add feature",
      author: "ALICE",
      reviewers: { approved: [], needs_work: [], pending: 1 },
      from: { branch: "feature", commit: "abc123", repository: "PROJ/app" },
      my_status: "UNAPPROVED",
      merge: { can_merge: false, vetoes: ["Not enough approvals: 1 approval required"] },
      open_tasks: [{ id: 50, task: "OPEN", text: "Fix tests" }],
      pending_review_comments: [{ id: 70, pending: true }],
    });
    expect(pr["auto_merge"]).toBeUndefined();
    expect(pr["comment_threads"]).toEqual([
      {
        id: 60,
        version: 1,
        author: "BOB",
        text: "Rename this",
        created: "2023-11-14T22:13:20.000Z",
        anchor: { path: "src/app.ts", line: 4, line_type: "ADDED", start_line: 2 },
        replies: [{ id: 61, version: 1, author: "BOB", text: "Done", created: "2023-11-14T22:13:20.000Z" }],
      },
    ]);
    expect(JSON.stringify(pr)).not.toContain("links");
    expect(await call(client, "get_pull_request", target)).not.toContain("\n  ");
  });

  test("list_pull_requests reads a repository and the dashboard", async () => {
    const repo = await callJson(client, "list_pull_requests", { project: "PROJ", repository: "app", draft: false });
    expect(repo).toMatchObject({ pull_requests: [{ id: 7, reviewers: { approved: [], needs_work: [], pending: 1 } }] });
    expect(JSON.stringify(repo)).not.toContain("description");
    expect(recorded.at(-1)?.query).toContain("draft=false");
    await callJson(client, "list_pull_requests", { role: "REVIEWER", state: "ALL" });
    expect(recorded.at(-1)).toMatchObject({ path: "/rest/api/latest/dashboard/pull-requests" });
    expect(recorded.at(-1)?.query).not.toContain("state=");
  });

  test("get_pull_request_diff returns raw text for the PR and one file", async () => {
    expect(await call(client, "get_pull_request_diff", target)).toBe(DIFF);
    expect(await call(client, "get_pull_request_diff", { ...target, path: "src/app.ts", context_lines: 5 })).toBe(DIFF);
    expect(recorded.at(-1)).toMatchObject({
      path: `${PR}/diff/src/app.ts`,
      query: "?contextLines=5",
      accept: "text/plain",
    });
  });

  test("get_pull_request_diff summarises a large diff unless full is set", async () => {
    const large = { ...target, pull_request_id: 8 };
    expect(await callJson(client, "get_pull_request_diff", large)).toEqual({
      truncated: true,
      files: [{ path: "src/app.ts", added: 5000, removed: 0 }],
      hint: `Diff is ${LARGE_DIFF.length} chars; call again with path for one file, or full: true for everything`,
    });
    expect(await call(client, "get_pull_request_diff", { ...large, full: true })).toBe(LARGE_DIFF);
  });

  test("create_pull_request sends refs, reviewers and draft", async () => {
    await callJson(client, "create_pull_request", {
      project: "PROJ",
      repository: "app",
      title: "New",
      source_branch: "feature",
      target_branch: "refs/heads/main",
      reviewers: ["jdoe"],
      draft: true,
    });
    expect(BodySchema.parse(JSON.parse(recorded.at(-1)?.body ?? "{}"))).toMatchObject({
      fromRef: { id: "refs/heads/feature" },
      toRef: { id: "refs/heads/main" },
      reviewers: [{ user: { name: "jdoe" } }],
      draft: true,
    });
  });

  test("update_pull_request retries once with the fresh version and keeps reviewers", async () => {
    const pr = await callJson(client, "update_pull_request", { ...target, title: "Renamed" });
    expect(pr).toMatchObject({ title: "Renamed", version: 4 });
    const puts = recorded.filter((entry) => entry.method === "PUT" && entry.path === PR);
    expect(puts.map((entry) => BodySchema.parse(JSON.parse(entry.body ?? "{}"))["version"])).toEqual([3, 4]);
    expect(BodySchema.parse(JSON.parse(puts[1]?.body ?? "{}"))["reviewers"]).toEqual([{ user: { name: "jdoe" } }]);
  });

  test("merge_pull_request merges with version and auto-merge flag", async () => {
    expect(
      await callJson(client, "merge_pull_request", { ...target, auto_merge: true, strategy: "squash" }),
    ).toMatchObject({
      state: "MERGED",
    });
    expect(recorded.at(-1)?.query).toBe("?version=4");
    expect(BodySchema.parse(JSON.parse(recorded.at(-1)?.body ?? "{}"))).toMatchObject({
      autoMerge: true,
      strategyId: "squash",
    });
  });

  test("add_comment sends a multi-line anchor, suggestion and pending state", async () => {
    const created = await callJson(client, "add_comment", {
      ...target,
      text: "Simplify",
      path: "src/app.ts",
      line: 12,
      line_type: "ADDED",
      start_line: 10,
      suggestion: "return x;",
      pending: true,
    });
    expect(created).toMatchObject({ id: 101, pending: true });
    expect(BodySchema.parse(JSON.parse(recorded.at(-1)?.body ?? "{}"))).toEqual({
      text: "Simplify\n\n```suggestion\nreturn x;\n```",
      anchor: {
        diffType: "EFFECTIVE",
        path: "src/app.ts",
        line: 12,
        lineType: "ADDED",
        fileType: "TO",
        multilineMarker: { startLine: 10, startLineType: "ADDED" },
        multilineSpan: { dstSpanStart: 10, dstSpanEnd: 12 },
      },
      state: "PENDING",
    });
    expect(recorded.at(-2)).toMatchObject({
      method: "GET",
      path: `${PR}/diff/src/app.ts`,
      query: "?withComments=false",
      accept: "application/json",
    });
    await callJson(client, "add_comment", { ...target, text: "Ship it", severity: "BLOCKER", parent_id: 60 });
    expect(BodySchema.parse(JSON.parse(recorded.at(-1)?.body ?? "{}"))).toEqual({
      text: "Ship it",
      parent: { id: 60 },
      severity: "BLOCKER",
    });
  });

  test("manage_comment covers each action", async () => {
    const ids = { ...target, comment_id: 101 };
    expect(await callJson(client, "manage_comment", { ...ids, action: "edit", text: "New" })).toMatchObject({
      text: "New",
    });
    await callJson(client, "manage_comment", { ...ids, action: "resolve_thread" });
    expect(BodySchema.parse(JSON.parse(recorded.at(-1)?.body ?? "{}"))).toEqual({ threadResolved: true, version: 1 });
    await callJson(client, "manage_comment", { ...ids, action: "resolve_task" });
    expect(BodySchema.parse(JSON.parse(recorded.at(-1)?.body ?? "{}"))).toEqual({ state: "RESOLVED", version: 1 });
    await callJson(client, "manage_comment", { ...ids, action: "apply_suggestion", suggestion_index: 1 });
    expect(BodySchema.parse(JSON.parse(recorded.at(-1)?.body ?? "{}"))).toEqual({
      commentVersion: 1,
      pullRequestVersion: 4,
      suggestionIndex: 1,
    });
    expect(await callJson(client, "manage_comment", { ...ids, action: "react", emoticon: "thumbsup" })).toEqual({
      comment_id: 101,
      emoticon: "thumbsup",
      reacted: true,
    });
    expect(await callJson(client, "manage_comment", { ...ids, action: "delete" })).toEqual({ deleted: 101 });
    expect(recorded.at(-1)).toMatchObject({ method: "DELETE", query: "?version=1" });
    const failure = await call(client, "manage_comment", { ...ids, action: "react" }).catch(String);
    expect(failure).toContain("emoticon is required for react");
  });

  test("submit_review publishes with status, or discards", async () => {
    expect(await callJson(client, "submit_review", { ...target, status: "approved", comment: "LGTM" })).toEqual({
      published: true,
      status: "approved",
    });
    expect(BodySchema.parse(JSON.parse(recorded.at(-1)?.body ?? "{}"))).toEqual({
      commentText: "LGTM",
      lastReviewedCommit: "abc123",
      participantStatus: "approved",
    });
    expect(await callJson(client, "submit_review", { ...target, action: "discard" })).toEqual({ discarded: true });
  });

  test("upload_attachment sends the file as multipart and returns the link", async () => {
    const dir = mkdtempSync(join(tmpdir(), "e2e-attachment-"));
    try {
      const path = join(dir, "screenshot.png");
      writeFileSync(path, PNG);
      expect(await callJson(client, "upload_attachment", { project: "PROJ", repository: "app", path })).toEqual({
        id: "abc123",
        link: "attachment:12/abc123",
      });
      const sent = recorded.at(-1);
      expect(sent).toMatchObject({ method: "POST", path: "/rest/api/latest/projects/PROJ/repos/app/attachments" });
      const form = await new Response(new Blob([sent?.raw ?? ""]), {
        headers: { "content-type": sent?.contentType ?? "" },
      }).formData();
      const file = form.get("file");
      expect([...form.keys()]).toEqual(["file"]);
      expect(file).toBeInstanceOf(File);
      expect(file instanceof File ? file.name : "").toBe("screenshot.png");
      expect(file instanceof File ? Buffer.from(await file.arrayBuffer()).equals(PNG) : false).toBe(true);
      const failure = await call(client, "upload_attachment", {
        project: "PROJ",
        repository: "app",
        path: "a.png",
      }).catch(String);
      expect(failure).toContain("path must be absolute");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("search finds the pull request comments endpoint", async () => {
    const outcome = await callJson(client, "search", {
      code: `async () => {
          const op = spec.paths["/rest/api/latest/projects/{projectKey}/repos/{repositorySlug}/pull-requests/{pullRequestId}/comments"].post;
          return { version: spec.version, summary: op.summary, marker: Object.keys(op.requestBody.content["application/json"].schema.properties.anchor.properties) };
        }`,
    });
    expect(outcome).toMatchObject({
      result: { version: "10.5", summary: "Add pull request comment" },
      logs: [],
    });
    expect(JSON.stringify(outcome)).toContain("multilineMarker");
  });

  test("execute calls Bitbucket through the host with the server's token", async () => {
    const outcome = await callJson(client, "execute", {
      code: `async () => {
          const [branches, missing] = await Promise.all([
            bitbucket.request({ method: "GET", path: "/rest/api/latest/projects/PROJ/repos/app/branches", query: { filterText: "release" } }),
            bitbucket.request({ method: "GET", path: "/rest/api/latest/nope" }).catch((err) => err.message),
          ]);
          console.log("found", branches.values.length);
          return { branches: branches.values.map((b) => b.displayId), missing };
        }`,
    });
    expect(outcome).toEqual({
      result: {
        branches: ["release/1"],
        missing:
          "GET /rest/api/latest/nope returned HTTP 404: No route for GET /rest/api/latest/nope (request id req-1)",
      },
      logs: ["found 1"],
    });
  });

  test("get_pull_request reports auto-merge and keeps going when a side call fails", async () => {
    const pr = await callJson(client, "get_pull_request", { ...target, pull_request_id: 8 });
    expect(pr).toMatchObject({
      id: 8,
      auto_merge: { strategy: "squash", target: "refs/heads/main", requested: "1970-01-01T00:00:00.000Z" },
      merge: { error: `GET ${PR_8}/merge returned HTTP 500: Merge check plugin crashed (request id req-1)` },
    });
  });

  test("manage_comment reopens threads and tasks and removes reactions", async () => {
    const ids = { ...target, comment_id: 101 };
    await callJson(client, "manage_comment", { ...ids, action: "reopen_thread" });
    expect(BodySchema.parse(JSON.parse(recorded.at(-1)?.body ?? "{}"))).toEqual({ threadResolved: false, version: 1 });
    await callJson(client, "manage_comment", { ...ids, action: "reopen_task" });
    expect(BodySchema.parse(JSON.parse(recorded.at(-1)?.body ?? "{}"))).toEqual({ state: "OPEN", version: 1 });
    expect(await callJson(client, "manage_comment", { ...ids, action: "unreact", emoticon: "thumbsup" })).toEqual({
      comment_id: 101,
      emoticon: "thumbsup",
      reacted: false,
    });
    expect(recorded.at(-1)?.method).toBe("DELETE");
  });

  test("update_pull_request moves the target branch", async () => {
    await callJson(client, "update_pull_request", { ...target, target_branch: "develop" });
    expect(BodySchema.parse(JSON.parse(recorded.at(-1)?.body ?? "{}"))["toRef"]).toEqual({
      id: "refs/heads/develop",
      repository: { slug: "app", project: { key: "PROJ" } },
    });
  });

  test("tools reject inconsistent input before calling Bitbucket", async () => {
    const before = recorded.length;
    const invalid: [string, Record<string, unknown>][] = [
      ["list_pull_requests", { project: "PROJ" }],
      ["list_pull_requests", { project: "PROJ", repository: "app", role: "AUTHOR" }],
      ["list_pull_requests", { draft: true }],
      ["submit_review", { ...target, action: "discard", status: "approved" }],
      ["add_comment", { ...target, text: "x", parent_id: 60, path: "a.ts" }],
      ["add_comment", { ...target, text: "x", suggestion: "y" }],
      ["manage_comment", { ...target, comment_id: 101, action: "edit" }],
    ];
    const failures = await Promise.all(invalid.map(([name, args]) => call(client, name, args).catch(String)));
    expect(failures.map((failure) => failure.replace(/^Error: /u, ""))).toEqual([
      "Pass both project and repository, or neither for your dashboard",
      "role applies to the dashboard listing; omit project and repository",
      "draft and filter_text need project and repository; the dashboard does not support them",
      "status and comment apply to publish only",
      "Replies inherit the parent's anchor; omit path and line",
      "suggestion needs path, line and line_type",
      "text is required for edit",
    ]);
    expect(recorded.length).toBe(before);
  });

  test("a result over 1 MB becomes a size error", async () => {
    const failure = await call(client, "execute", { code: `async () => "x".repeat(1100000)`, truncate: false }).catch(
      String,
    );
    expect(JSON.parse(failure.replace(/^Error: /u, ""))).toEqual({
      error: "Response too large to serialize",
      hint: "Narrow the request: a path filter, a smaller limit, or truncate left on.",
    });
  });

  test("every request carried the bearer token and nothing leaked it", () => {
    expect(recorded.length).toBeGreaterThan(20);
    expect(recorded.every((entry) => entry.auth === `Bearer ${TOKEN}`)).toBe(true);
  });
});

describe.each([
  ["node", "node"],
  ["in process", IN_PROCESS],
])("tool exposure (%s)", (_, command) => {
  test("read-only mode hides write tools and refuses writes from execute", async () => {
    const client = await connect(command, { BITBUCKET_READ_ONLY: "true" });
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).toSorted()).toEqual([
        "execute",
        "get_pull_request",
        "get_pull_request_diff",
        "list_pull_requests",
        "search",
      ]);
      const before = recorded.length;
      const outcome = await callJson(client, "execute", {
        code: `async () => bitbucket.request({ method: "DELETE", path: "${PR}/review" })`,
      });
      expect(outcome["error"]).toBe(`DELETE ${PR}/review refused: BITBUCKET_READ_ONLY is true`);
      expect(recorded.length).toBe(before);
    } finally {
      await client.close();
    }
  });

  test.each([
    { label: "10.2.9", version: "10.2.9", listed: false },
    { label: "10.5.0", version: "10.5.0", listed: true },
    { label: "an unreadable version", version: undefined, listed: true },
  ])("upload_attachment is listed: $listed on a server with $label", async ({ version, listed }) => {
    serverVersion = version;
    const client = await connect(command);
    try {
      const { tools } = await client.listTools();
      expect(tools.some((tool) => tool.name === "upload_attachment")).toBe(listed);
    } finally {
      serverVersion = "10.5.0";
      await client.close();
    }
  });

  test("code tool set exposes only search and execute", async () => {
    const client = await connect(command, { BITBUCKET_TOOLS: "code" });
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).toSorted()).toEqual(["execute", "search"]);
    } finally {
      await client.close();
    }
  });
});
