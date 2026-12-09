import { setTimeout as sleep } from "node:timers/promises";
import {
  MAX_ATTEMPTS,
  MAX_ERROR_DETAIL_CHARS,
  RETRY_BASE_DELAY_MS,
  RETRY_MAX_DELAY_MS,
  RETRYABLE_GET_STATUSES,
} from "$constants";
import type { Call, BitbucketRequest, ResolvedConfig } from "$types";
import { ApplicationPropertiesSchema, ErrorBodySchema } from "$schema";

const UNSAFE_SEGMENT = /^\.{1,2}$|[/\\\p{Cc}]/u;

export class BitbucketError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "BitbucketError";
  }
}

export function segment(value: string | number): string {
  const text = String(value);
  if (text === "" || UNSAFE_SEGMENT.test(text)) {
    throw new Error(
      `Invalid path segment "${text}": empty, ".", "..", "/", "\\" and control characters are not allowed`,
    );
  }
  return encodeURIComponent(text);
}

export function filePath(path: string): string {
  return path
    .split("/")
    .filter((part) => part !== "")
    .map((part) => segment(part))
    .join("/");
}

export function pullRequestPath(project: string, repository: string, id: number): string {
  return `/rest/api/latest/projects/${segment(project)}/repos/${segment(repository)}/pull-requests/${segment(id)}`;
}

export function atLeast(version: string, minimum: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  const [wantMajor = 0, wantMinor = 0] = minimum.split(".").map(Number);
  return major > wantMajor || (major === wantMajor && minor >= wantMinor);
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

function backoff(attempt: number, retryAfter: string | null): number {
  const seconds = Number(retryAfter);
  if (retryAfter !== null && retryAfter !== "" && Number.isFinite(seconds))
    return Math.min(seconds * 1000, RETRY_MAX_DELAY_MS);
  const ceiling = Math.min(RETRY_BASE_DELAY_MS * 2 ** attempt, RETRY_MAX_DELAY_MS);
  return ceiling / 2 + Math.random() * (ceiling / 2);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function errorMessage(text: string): string {
  const parsed = ErrorBodySchema.safeParse(parseJson(text));
  if (parsed.success) {
    return parsed.data.errors
      .map((error) => error.message ?? "")
      .filter((message) => message !== "")
      .join("; ");
  }
  return text
    .replaceAll(/<[^>]*>/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, MAX_ERROR_DETAIL_CHARS);
}

export class BitbucketClient {
  private readonly baseUrl: string;
  private readonly origin: string;
  private readonly restPrefix: string;
  private readonly token: string;
  private readonly timeout: number;
  private readonly configuredUser: string | undefined;
  private observedUser: string | undefined;
  private serverVersion: Promise<string> | undefined;

  constructor(config: ResolvedConfig) {
    this.baseUrl = config.baseUrl;
    this.origin = new URL(config.baseUrl).origin;
    this.restPrefix = `${new URL(config.baseUrl).pathname.replace(/\/$/u, "")}/rest/`;
    this.token = config.token;
    this.timeout = config.timeout;
    this.configuredUser = config.username;
  }

  get username(): string | undefined {
    return this.configuredUser ?? this.observedUser;
  }

  resolve(path: string): URL {
    if (!path.startsWith("/rest/")) {
      throw new Error(`Path must start with /rest/: ${path}`);
    }
    const [pathname = ""] = path.split(/[?#]/u, 1);
    // Tomcat drops ";params" from a segment before normalising, so "..;" would act as "..".
    if (pathname.includes(";") || /%3b/iu.test(pathname)) {
      throw new Error(`Path must not contain ";": ${path}`);
    }
    if (pathname.split("/").some((part) => [".", ".."].includes(decoded(part)))) {
      throw new Error(`Path must not contain . or .. segments: ${path}`);
    }
    const url = new URL(`${this.baseUrl}${path}`);
    if (url.origin !== this.origin || !url.pathname.startsWith(this.restPrefix)) {
      throw new Error(`Path resolves outside ${this.baseUrl}/rest/: ${path}`);
    }
    return url;
  }

  request({ method, path, query, body, accept }: BitbucketRequest, signal?: AbortSignal): Promise<unknown> {
    let url: URL;
    try {
      url = this.resolve(path);
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: accept ?? "application/json",
    };
    let payload: string | FormData | null = null;
    if (body instanceof FormData) {
      headers["X-Atlassian-Token"] = "no-check";
      payload = body;
    } else if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    return this.send({ method, url, headers, body: payload, signal }, 0);
  }

  private async send(call: Call, attempt: number): Promise<unknown> {
    const { method, url, signal } = call;
    const timer = AbortSignal.timeout(this.timeout);
    const failure = (err: unknown): Error => {
      if (signal?.aborted === true) return new Error(`${method} ${url.pathname} aborted`);
      if (timer.aborted) return new Error(`${method} ${url.pathname} timed out after ${this.timeout} ms`);
      const cause = err instanceof Error && err.cause instanceof Error ? err.cause : err;
      return new Error(`${method} ${url.pathname} failed: ${cause instanceof Error ? cause.message : String(cause)}`);
    };
    const retry = async (retryAfter: string | null): Promise<unknown> => {
      await sleep(backoff(attempt, retryAfter));
      return this.send(call, attempt + 1);
    };
    const canRetry = attempt + 1 < MAX_ATTEMPTS;

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: call.headers,
        body: call.body,
        redirect: "manual",
        signal: signal === undefined ? timer : AbortSignal.any([signal, timer]),
      });
    } catch (err) {
      if (method === "GET" && !timer.aborted && signal?.aborted !== true && canRetry) return retry(null);
      throw failure(err);
    }

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new Error(`${method} ${url.pathname} was redirected (HTTP ${response.status}); redirects are not followed`);
    }

    const user = response.headers.get("x-ausername");
    if (user !== null && user !== "") this.observedUser = user;

    const retryable = response.status === 429 || (method === "GET" && RETRYABLE_GET_STATUSES.has(response.status));
    if (retryable && canRetry) {
      await response.body?.cancel();
      return retry(response.headers.get("retry-after"));
    }

    let text: string;
    try {
      text = await response.text();
    } catch (err) {
      throw failure(err);
    }
    if (!response.ok) {
      const requestId = response.headers.get("x-arequestid");
      const detail = errorMessage(text);
      throw new BitbucketError(
        response.status,
        `${method} ${url.pathname} returned HTTP ${response.status}` +
          (detail === "" ? "" : `: ${detail}`) +
          (requestId === null ? "" : ` (request id ${requestId})`),
      );
    }
    if (text === "") return undefined;
    return response.headers.get("content-type")?.includes("json") === true ? (parseJson(text) ?? text) : text;
  }

  version(): Promise<string> {
    this.serverVersion ??= this.request({ method: "GET", path: "/rest/api/latest/application-properties" })
      .then((body) => ApplicationPropertiesSchema.parse(body).version)
      .catch((err: unknown) => {
        this.serverVersion = undefined;
        throw err;
      });
    return this.serverVersion;
  }

  async withFreshVersion<S extends { version: number }, T>(
    load: () => Promise<S>,
    attempt: (state: S) => Promise<T>,
  ): Promise<T> {
    const state = await load();
    try {
      return await attempt(state);
    } catch (err) {
      if (!(err instanceof BitbucketError && err.status === 409)) throw err;
      const fresh = await load();
      if (fresh.version === state.version) throw err;
      return attempt(fresh);
    }
  }
}
