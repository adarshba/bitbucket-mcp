import { describe, expect, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import { runSandbox } from "$code/sandbox.js";
import { MAX_REQUESTS_PER_EXECUTE } from "$constants";
import type { SandboxOutcome } from "$types";

function errorOf(outcome: SandboxOutcome): string {
  if (!("error" in outcome)) throw new Error(`Expected an error, got ${JSON.stringify(outcome)}`);
  return outcome.error;
}

describe("runSandbox", () => {
  test("returns the value of an async arrow", async () => {
    expect(await runSandbox({ code: "async () => ({ answer: 6 * 7 })", timeout: 5000 })).toEqual({
      result: { answer: 42 },
      logs: [],
    });
  });

  test("interrupts an infinite loop at the deadline", async () => {
    const started = Date.now();
    const outcome = await runSandbox({ code: "async () => { while (true) {} }", timeout: 300 });
    expect(errorOf(outcome)).toMatch(/interrupted|exceeded/iu);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("fails a memory bomb without taking down the host", async () => {
    const outcome = await runSandbox({
      code: 'async () => { const chunks = []; while (true) chunks.push("x".repeat(1 << 20) + chunks.length); }',
      timeout: 20_000,
    });
    expect(errorOf(outcome)).toMatch(/memory/iu);
  });

  test("times out a promise that never settles", async () => {
    const outcome = await runSandbox({ code: "async () => new Promise(() => {})", timeout: 200 });
    expect(errorOf(outcome)).toBe("Code exceeded 200 ms");
  });

  test("exposes no fetch, require, process or host internals", async () => {
    const outcome = await runSandbox({
      code: `async () => [typeof fetch, typeof require, typeof process, typeof setTimeout, typeof __call, typeof __log]`,
      timeout: 5000,
    });
    expect(outcome).toEqual({ result: Array.from({ length: 6 }, () => "undefined"), logs: [] });
  });

  test("runs host calls concurrently with Promise.all", async () => {
    let inFlight = 0;
    let peak = 0;
    const outcome = await runSandbox({
      code: `async () => Promise.all([1, 2, 3].map((n) => bitbucket.request({ n })))`,
      timeout: 5000,
      functions: {
        "bitbucket.request": async (args) => {
          inFlight++;
          peak = Math.max(peak, inFlight);
          await sleep(20);
          inFlight--;
          return args;
        },
      },
    });
    expect(outcome).toEqual({ result: [{ n: 1 }, { n: 2 }, { n: 3 }], logs: [] });
    expect(peak).toBe(3);
  });

  test("surfaces host errors as guest exceptions", async () => {
    const outcome = await runSandbox({
      code: `async () => { try { await bitbucket.request({}); } catch (err) { return err.message; } }`,
      timeout: 5000,
      functions: {
        "bitbucket.request": () => Promise.reject(new Error("GET /rest/x returned HTTP 404")),
      },
    });
    expect(outcome).toEqual({ result: "GET /rest/x returned HTTP 404", logs: [] });
  });

  test(`caps host calls at ${MAX_REQUESTS_PER_EXECUTE}`, async () => {
    let calls = 0;
    const outcome = await runSandbox({
      code: `async () => { for (let i = 0; i < ${MAX_REQUESTS_PER_EXECUTE + 5}; i++) await bitbucket.request({ i }); }`,
      timeout: 5000,
      functions: {
        "bitbucket.request": () => {
          calls++;
          return Promise.resolve(null);
        },
      },
    });
    expect(errorOf(outcome)).toBe(`Code exceeded ${MAX_REQUESTS_PER_EXECUTE} requests`);
    expect(calls).toBe(MAX_REQUESTS_PER_EXECUTE);
  });

  test("captures console output by level", async () => {
    const outcome = await runSandbox({
      code: `async () => { console.log("a", { b: 1 }); console.warn("careful"); console.error(new Error("boom").message); return null; }`,
      timeout: 5000,
    });
    expect(outcome).toEqual({ result: null, logs: ['a {"b":1}', "[warn] careful", "[error] boom"] });
  });

  test("reports guest exceptions and syntax errors", async () => {
    expect(await runSandbox({ code: "async () => { throw new TypeError('bad') }", timeout: 5000 })).toEqual({
      error: "TypeError: bad",
      logs: [],
    });
    expect(errorOf(await runSandbox({ code: "async () => {", timeout: 5000 }))).toContain("SyntaxError");
    expect(errorOf(await runSandbox({ code: "42", timeout: 5000 }))).toContain("async arrow function");
  });

  test("aborts host calls still running when the code times out", async () => {
    let signal: AbortSignal | undefined;
    const outcome = await runSandbox({
      code: `async () => bitbucket.request({ method: "POST" })`,
      timeout: 200,
      functions: {
        "bitbucket.request": (_, abort) => {
          signal = abort;
          return sleep(2000);
        },
      },
    });
    expect(errorOf(outcome)).toBe("Code exceeded 200 ms");
    expect(signal?.aborted).toBe(true);
  });

  test("reports a thrown non-Error value readably", async () => {
    const outcomes = await Promise.all(
      ["Promise.resolve(1)", "42", "{ code: 7 }", "undefined"].map((thrown) =>
        runSandbox({ code: `async () => { throw ${thrown}; }`, timeout: 5000 }),
      ),
    );
    expect(outcomes.map((outcome) => errorOf(outcome))).toEqual([
      "Code threw [object Promise]",
      "Code threw 42",
      'Code threw {"code":7}',
      "Code threw undefined",
    ]);
  });

  test("describes an error whose message is not a string", async () => {
    const outcome = await runSandbox({
      code: `async () => { const err = new Error("x"); Object.defineProperty(err, "message", { value: 42 }); throw err; }`,
      timeout: 5000,
    });
    expect(errorOf(outcome)).toContain('"message":42');
  });

  test("turns a host function that throws synchronously into a guest rejection", async () => {
    const outcome = await runSandbox({
      code: `async () => bitbucket.request({}).catch((err) => err.message)`,
      timeout: 5000,
      functions: {
        "bitbucket.request": () => {
          throw new Error("sync failure");
        },
      },
    });
    expect(outcome).toEqual({ result: "sync failure", logs: [] });
  });

  test("reports a global that is not valid JSON as a setup failure", async () => {
    const outcome = await runSandbox({ code: "async () => 1", timeout: 5000, globals: { spec: "{not json" } });
    expect(errorOf(outcome)).toStartWith("Sandbox setup failed:");
  });

  test("injects globals as parsed JSON", async () => {
    const outcome = await runSandbox({
      code: "async () => spec.paths.length",
      timeout: 5000,
      globals: { spec: JSON.stringify({ paths: [1, 2] }) },
    });
    expect(outcome).toEqual({ result: 2, logs: [] });
  });
});
