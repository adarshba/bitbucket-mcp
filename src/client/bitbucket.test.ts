import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { BitbucketError, BitbucketClient, atLeast, filePath, segment } from "$client/bitbucket.js";
import { loadConfig } from "$config/loader.js";

const { config } = loadConfig({ BITBUCKET_BASE_URL: "https://bb.example.com/ctx", BITBUCKET_TOKEN: "t" });
const client = new BitbucketClient(config);

describe("BitbucketClient.resolve", () => {
  test("keeps /rest/ paths under the configured base", () => {
    expect(client.resolve("/rest/api/latest/projects?limit=1").href).toBe(
      "https://bb.example.com/ctx/rest/api/latest/projects?limit=1",
    );
  });

  test("refuses paths outside /rest/", () => {
    expect(() => client.resolve("/admin")).toThrow("must start with /rest/");
    expect(() => client.resolve("rest/api")).toThrow("must start with /rest/");
    expect(() => client.resolve("https://evil.example.com/rest/api")).toThrow("must start with /rest/");
  });

  test("refuses traversal, including encoded and backslash forms", () => {
    expect(() => client.resolve("/rest/../admin")).toThrow(". or .. segments");
    for (const encoded of ["%2e%2e", "%2E%2E", ".%2E", "%2e.", "%2e"]) {
      expect(() => client.resolve(`/rest/api/${encoded}/admin`)).toThrow(". or .. segments");
    }
    expect(() => client.resolve("/rest/..\\..\\admin")).toThrow("outside");
  });

  test("refuses Tomcat path parameters that hide traversal", () => {
    for (const path of [
      "/rest/..;/plugins/servlet/x",
      "/rest/api/..;/..;/admin",
      "/rest/api;jsessionid=1/x",
      "/rest/api/%3B/x",
    ]) {
      expect(() => client.resolve(path)).toThrow(";");
    }
    expect(client.resolve("/rest/api/latest/projects?filter=a;b").search).toBe("?filter=a;b");
  });

  test("never leaves the configured origin", () => {
    expect(client.resolve("/rest//evil.example.com/x").origin).toBe("https://bb.example.com");
    expect(client.resolve("/rest/@evil.example.com").origin).toBe("https://bb.example.com");
  });
});

describe("path helpers", () => {
  test("segment encodes and rejects separators", () => {
    expect(segment("~jdoe")).toBe("~jdoe");
    expect(segment("a b")).toBe("a%20b");
    for (const bad of ["", ".", "..", "a/b", "a\\b", "a\nb"]) {
      expect(() => segment(bad)).toThrow("Invalid path segment");
    }
  });

  test("filePath encodes each segment and rejects ..", () => {
    expect(filePath("src/my file.ts")).toBe("src/my%20file.ts");
    expect(() => filePath("src/../../etc/passwd")).toThrow("Invalid path segment");
  });

  test("atLeast compares major and minor", () => {
    expect(atLeast("9.2.0", "9.2")).toBe(true);
    expect(atLeast("10.0.1", "9.2")).toBe(true);
    expect(atLeast("9.1.5", "9.2")).toBe(false);
    expect(atLeast("8.19.3", "9.2")).toBe(false);
  });
});

type Reply = (req: IncomingMessage, res: ServerResponse) => void;

const replies: Reply[] = [];
const seen: string[] = [];
const mock = createServer((req, res) => {
  seen.push(`${req.method ?? ""} ${req.url ?? ""}`);
  const reply = replies.shift();
  if (reply) reply(req, res);
  else res.writeHead(500).end();
});
let mockUrl = "";

beforeAll(async () => {
  await once(mock.listen(0, "127.0.0.1"), "listening");
  const address: AddressInfo | string | null = mock.address();
  if (address === null || typeof address === "string") throw new Error("Mock server has no port");
  mockUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(() => {
  mock.closeAllConnections();
  mock.close();
});

function failureOf(promise: Promise<unknown>): Promise<string> {
  return promise.then(() => "", String);
}

function mockClient(timeout = 5000): BitbucketClient {
  return new BitbucketClient(
    loadConfig({ BITBUCKET_BASE_URL: mockUrl, BITBUCKET_TOKEN: "t", BITBUCKET_TIMEOUT_MS: String(timeout) }).config,
  );
}

describe("BitbucketClient.request against a live socket", () => {
  test("version() refetches after a response that fails to decode", async () => {
    const bitbucket = mockClient();
    seen.length = 0;
    replies.push(
      (_, res) => {
        res.writeHead(200, { "content-type": "text/html" }).end("<html>proxy login</html>");
      },
      (_, res) => {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ version: "9.4.0" }));
      },
    );
    expect(await failureOf(bitbucket.version())).toContain("Invalid input");
    expect(await bitbucket.version()).toBe("9.4.0");
    expect(seen).toHaveLength(2);
  });

  test("does not follow redirects", async () => {
    const bitbucket = mockClient();
    seen.length = 0;
    replies.push((_, res) => {
      res.writeHead(302, { location: `${mockUrl}/rest/elsewhere` }).end();
    });
    const failure = await failureOf(bitbucket.request({ method: "POST", path: "/rest/api/latest/x", body: { a: 1 } }));
    expect(failure).toContain("POST /rest/api/latest/x was redirected (HTTP 302)");
    expect(seen).toEqual(["POST /rest/api/latest/x"]);
  });

  test("sends a FormData body as multipart without the JSON content type", async () => {
    const bitbucket = mockClient();
    const headers: IncomingMessage["headers"][] = [];
    replies.push((req, res) => {
      headers.push(req.headers);
      req.resume();
      res.writeHead(201).end();
    });
    const body = new FormData();
    body.set("file", new Blob(["hello"]), "a.txt");
    await bitbucket.request({ method: "POST", path: "/rest/api/latest/upload", body });
    expect(headers[0]?.["content-type"]).toMatch(/^multipart\/form-data; boundary=\S+$/u);
    expect(headers[0]?.["x-atlassian-token"]).toBe("no-check");
  });

  test("reports a stalled body as a timeout", async () => {
    const bitbucket = mockClient(300);
    replies.push((_, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write("{");
    });
    expect(await failureOf(bitbucket.request({ method: "POST", path: "/rest/api/latest/slow" }))).toBe(
      "Error: POST /rest/api/latest/slow timed out after 300 ms",
    );
  });

  test("aborts an in-flight request when the caller's signal fires", async () => {
    const bitbucket = mockClient();
    let closed = false;
    let answered = false;
    replies.push((req, res) => {
      req.socket.on("close", () => {
        closed = true;
      });
      setTimeout(() => {
        answered = !closed;
        if (!closed) res.writeHead(200).end();
      }, 1000);
    });
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort();
    }, 100);
    expect(
      await failureOf(
        bitbucket.request({ method: "POST", path: "/rest/api/latest/write", body: {} }, controller.signal),
      ),
    ).toBe("Error: POST /rest/api/latest/write aborted");
    await sleep(1200);
    expect(closed).toBe(true);
    expect(answered).toBe(false);
  });
});

describe("BitbucketClient retries and error bodies", () => {
  test("retries a GET on 503 honouring Retry-After", async () => {
    const bitbucket = mockClient();
    seen.length = 0;
    replies.push(
      (_, res) => {
        res.writeHead(503, { "retry-after": "0" }).end("busy");
      },
      (_, res) => {
        res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      },
    );
    expect(await bitbucket.request({ method: "GET", path: "/rest/api/latest/x" })).toEqual({ ok: true });
    expect(seen).toHaveLength(2);
  });

  test("gives up after the last attempt with jittered backoff", async () => {
    const bitbucket = mockClient();
    seen.length = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      replies.push((_, res) => {
        res.writeHead(502, { "content-type": "text/html" }).end("<html><body><h1>Bad   gateway</h1></body></html>");
      });
    }
    expect(await failureOf(bitbucket.request({ method: "GET", path: "/rest/api/latest/x" }))).toBe(
      "BitbucketError: GET /rest/api/latest/x returned HTTP 502: Bad gateway",
    );
    expect(seen).toHaveLength(3);
  });

  test("does not retry a POST on 503", async () => {
    const bitbucket = mockClient();
    seen.length = 0;
    replies.push((_, res) => {
      res.writeHead(503, { "x-arequestid": "abc" }).end();
    });
    expect(await failureOf(bitbucket.request({ method: "POST", path: "/rest/api/latest/x", body: {} }))).toBe(
      "BitbucketError: POST /rest/api/latest/x returned HTTP 503 (request id abc)",
    );
    expect(seen).toHaveLength(1);
  });

  test("returns text for invalid JSON and for text responses", async () => {
    const bitbucket = mockClient();
    replies.push(
      (_, res) => {
        res.writeHead(200, { "content-type": "application/json" }).end("not json");
      },
      (_, res) => {
        res.writeHead(200, { "content-type": "text/plain" }).end("plain");
      },
      (_, res) => {
        res.writeHead(204).end();
      },
    );
    expect(await bitbucket.request({ method: "GET", path: "/rest/a" })).toBe("not json");
    expect(await bitbucket.request({ method: "GET", path: "/rest/b" })).toBe("plain");
    expect(await bitbucket.request({ method: "DELETE", path: "/rest/c" })).toBeUndefined();
  });

  test("reports a refused connection with its cause, after retrying a GET", async () => {
    const bitbucket = new BitbucketClient(
      loadConfig({ BITBUCKET_BASE_URL: "http://127.0.0.1:9", BITBUCKET_TOKEN: "t" }).config,
    );
    expect(await failureOf(bitbucket.request({ method: "POST", path: "/rest/api/latest/x" }))).toStartWith(
      "Error: POST /rest/api/latest/x failed:",
    );
    expect(await failureOf(bitbucket.request({ method: "GET", path: "/rest/api/latest/x" }))).toStartWith(
      "Error: GET /rest/api/latest/x failed:",
    );
  });

  test("rejects invalid paths as a rejected promise", async () => {
    expect(await failureOf(mockClient().request({ method: "GET", path: "/admin" }))).toBe(
      "Error: Path must start with /rest/: /admin",
    );
  });

  test("withFreshVersion rethrows a 409 when the version did not change", async () => {
    const bitbucket = mockClient();
    let attempts = 0;
    const conflict = await failureOf(
      bitbucket.withFreshVersion(
        () => Promise.resolve({ version: 1 }),
        () => {
          attempts++;
          return Promise.reject(new BitbucketError(409, "conflict"));
        },
      ),
    );
    expect(conflict).toBe("BitbucketError: conflict");
    expect(attempts).toBe(1);
  });
});
