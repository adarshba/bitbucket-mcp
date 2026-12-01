import { describe, expect, test } from "bun:test";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { BitbucketClient } from "$client/bitbucket.js";
import { createExecuteHandler } from "$code/execute.js";
import { loadConfig } from "$config/loader.js";

const OutcomeSchema = z.object({ error: z.string(), logs: z.array(z.string()) });

const { config } = loadConfig({ BITBUCKET_BASE_URL: "http://127.0.0.1:9", BITBUCKET_TOKEN: "t" });

async function run(code: string, readOnly: boolean) {
  const execute = createExecuteHandler(new BitbucketClient(config), 5000, readOnly);
  return OutcomeSchema.parse(JSON.parse(await execute({ code })));
}

describe("execute egress guard", () => {
  test("refuses writes in read-only mode before any request", async () => {
    const outcome = await run(
      `async () => bitbucket.request({ method: "POST", path: "/rest/api/latest/projects/P/repos/r/pull-requests" })`,
      true,
    );
    expect(outcome.error).toContain("refused: BITBUCKET_READ_ONLY is true");
  });

  test("refuses paths outside /rest/ and other origins", async () => {
    const outcomes = await Promise.all(
      ["/admin", "https://evil.example.com/rest/api", "/rest/../admin"].map((path) =>
        run(`async () => bitbucket.request({ method: "GET", path: ${JSON.stringify(path)} })`, false),
      ),
    );
    for (const outcome of outcomes) expect(outcome.error).toMatch(/must start with \/rest\/|\. or \.\. segments/u);
  });

  test("refuses headers so guests cannot set Authorization", async () => {
    const outcome = await run(
      `async () => bitbucket.request({ method: "GET", path: "/rest/api/latest/projects", headers: { Authorization: "x" } })`,
      false,
    );
    expect(outcome.error).toContain("Invalid bitbucket.request options");
  });
});

describe("execute timeout", () => {
  test("aborts a slow write when the code times out", async () => {
    let closed = false;
    let completed = false;
    const server = createServer((req, res) => {
      req.socket.on("close", () => {
        closed = true;
      });
      setTimeout(() => {
        if (closed) return;
        completed = true;
        res.writeHead(204).end();
      }, 1500);
    });
    await once(server.listen(0, "127.0.0.1"), "listening");
    try {
      const address: AddressInfo | string | null = server.address();
      if (address === null || typeof address === "string") throw new Error("Server has no port");
      const slow = loadConfig({ BITBUCKET_BASE_URL: `http://127.0.0.1:${address.port}`, BITBUCKET_TOKEN: "t" }).config;
      const execute = createExecuteHandler(new BitbucketClient(slow), 300, false);
      const outcome = OutcomeSchema.parse(
        JSON.parse(
          await execute({
            code: `async () => bitbucket.request({ method: "POST", path: "/rest/api/latest/projects/P/repos/r/pull-requests", body: {} })`,
          }),
        ),
      );
      expect(outcome.error).toBe("Code exceeded 300 ms");
      await sleep(1700);
      expect(closed).toBe(true);
      expect(completed).toBe(false);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
