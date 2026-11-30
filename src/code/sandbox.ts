import { getQuickJS, shouldInterruptAfterDeadline, type QuickJSDeferredPromise } from "quickjs-emscripten";
import { z } from "zod";
import {
  MAX_LOG_CHARS,
  MAX_LOG_LINES,
  MAX_REQUESTS_PER_EXECUTE,
  SANDBOX_MEMORY_LIMIT_BYTES,
  SANDBOX_STACK_SIZE_BYTES,
} from "$constants";
import type { SandboxOptions, SandboxOutcome } from "$types";

const GuestErrorSchema = z.object({ name: z.string().optional(), message: z.string() });

const quickjs = getQuickJS();

function describe(thrown: unknown): string {
  const parsed = GuestErrorSchema.safeParse(thrown);
  if (parsed.success) {
    const { name, message } = parsed.data;
    return name === undefined || name === "Error" ? message : `${name}: ${message}`;
  }
  if (typeof thrown === "string") return thrown;
  if (thrown === undefined) return "undefined";
  return JSON.stringify(thrown);
}

function prelude(globals: string[], functions: string[]): string {
  return `(() => {
  const log = globalThis.__log;
  const call = globalThis.__call;
  delete globalThis.__log;
  delete globalThis.__call;
  const text = (value) => {
    if (typeof value === "string") return value;
    try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
  };
  globalThis.console = Object.fromEntries(
    ["log", "info", "warn", "error", "debug"].map((level) => [level, (...values) => log(level, values.map(text).join(" "))]),
  );
  for (const name of ${JSON.stringify(globals)}) {
    globalThis[name] = JSON.parse(globalThis["__global_" + name]);
    delete globalThis["__global_" + name];
  }
  for (const name of ${JSON.stringify(functions)}) {
    const [owner, method] = name.split(".");
    globalThis[owner] ??= {};
    globalThis[owner][method] = async (args) => JSON.parse(await call(name, JSON.stringify(args ?? null)));
  }
})();`;
}

function wrap(code: string): string {
  return `(async () => {
  const fn = (${code}
  );
  if (typeof fn !== "function") throw new TypeError("code must be an async arrow function, e.g. async () => { ... }");
  try {
    return JSON.stringify(await fn()) ?? "null";
  } catch (err) {
    if (err instanceof Error) throw err;
    let text;
    try { text = JSON.stringify(err); } catch {}
    throw new Error("Code threw " + (text && text !== "{}" ? text : String(err)));
  }
})()`;
}

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Code exceeded ${ms} ms`));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer);
  });
}

export async function runSandbox({
  code,
  timeout,
  globals = {},
  functions = {},
}: SandboxOptions): Promise<SandboxOutcome> {
  const runtime = (await quickjs).newRuntime();
  runtime.setMemoryLimit(SANDBOX_MEMORY_LIMIT_BYTES);
  runtime.setMaxStackSize(SANDBOX_STACK_SIZE_BYTES);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + timeout));
  const vm = runtime.newContext();

  const logs: string[] = [];
  let calls = 0;
  let disposed = false;
  const pending = new Set<QuickJSDeferredPromise>();
  const abort = new AbortController();

  const log = vm.newFunction("__log", (levelHandle, lineHandle) => {
    if (logs.length >= MAX_LOG_LINES) return;
    const level = vm.getString(levelHandle);
    const line = vm.getString(lineHandle).slice(0, MAX_LOG_CHARS);
    logs.push(level === "log" || level === "info" ? line : `[${level}] ${line}`);
  });
  const call = vm.newFunction("__call", (nameHandle, argsHandle) => {
    const host = functions[vm.getString(nameHandle)];
    const args: unknown = JSON.parse(vm.getString(argsHandle));
    const deferred = vm.newPromise();
    pending.add(deferred);

    calls++;
    let outcome: Promise<unknown>;
    if (calls > MAX_REQUESTS_PER_EXECUTE) {
      outcome = Promise.reject(new Error(`Code exceeded ${MAX_REQUESTS_PER_EXECUTE} requests`));
    } else if (host === undefined) {
      outcome = Promise.reject(new Error("Unknown host function"));
    } else {
      try {
        outcome = host(args, abort.signal);
      } catch (err) {
        outcome = Promise.reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
    outcome.then(
      (value) => {
        if (disposed) return;
        vm.newString(JSON.stringify(value ?? null)).consume((handle) => {
          deferred.resolve(handle);
        });
      },
      (err: unknown) => {
        if (disposed) return;
        vm.newError(err instanceof Error ? err.message : String(err)).consume((handle) => {
          deferred.reject(handle);
        });
      },
    );
    void deferred.settled.then(() => {
      pending.delete(deferred);
      if (!disposed) runtime.executePendingJobs().dispose();
    });
    return deferred.handle;
  });
  vm.setProp(vm.global, "__log", log);
  vm.setProp(vm.global, "__call", call);
  log.dispose();
  call.dispose();
  for (const [name, json] of Object.entries(globals)) {
    vm.newString(json).consume((handle) => {
      vm.setProp(vm.global, `__global_${name}`, handle);
    });
  }

  try {
    const setup = vm.evalCode(prelude(Object.keys(globals), Object.keys(functions)), "prelude.js");
    if (setup.error) {
      const message = describe(vm.dump(setup.error));
      setup.error.dispose();
      return { error: `Sandbox setup failed: ${message}`, logs };
    }
    setup.value.dispose();

    const started = vm.evalCode(wrap(code), "code.js");
    if (started.error) {
      const message = describe(vm.dump(started.error));
      started.error.dispose();
      return { error: message, logs };
    }
    const settled = vm.resolvePromise(started.value);
    started.value.dispose();
    runtime.executePendingJobs().dispose();

    const outcome = await withDeadline(settled, timeout);
    if (outcome.error) {
      const message = describe(vm.dump(outcome.error));
      outcome.error.dispose();
      return { error: message, logs };
    }
    const text = vm.getString(outcome.value);
    outcome.value.dispose();
    return { result: z.json().parse(JSON.parse(text)), logs };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err), logs };
  } finally {
    disposed = true;
    abort.abort();
    for (const deferred of pending) deferred.dispose();
    vm.dispose();
    runtime.dispose();
  }
}
