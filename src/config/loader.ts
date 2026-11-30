import { z } from "zod";
import pkg from "$package" with { type: "json" };
import { EnvSchema } from "$schema";
import type { ConfigResolutionResult } from "$types";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function loadConfig(env: NodeJS.ProcessEnv): ConfigResolutionResult {
  const present: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    const trimmed = value?.trim();
    if (key.startsWith("BITBUCKET_") && trimmed !== undefined && trimmed !== "") present[key] = trimmed;
  }

  const parsed = EnvSchema.safeParse(present);
  if (!parsed.success) {
    throw new Error(`Configuration error:\n${z.prettifyError(parsed.error)}`);
  }

  const warnings: string[] = [];
  const url = new URL(parsed.data.BITBUCKET_BASE_URL);
  const trimmedPath = url.pathname.replace(/\/+$/u, "");
  const basePath = trimmedPath.replace(/\/rest$/u, "");
  if (trimmedPath.endsWith("/rest")) {
    warnings.push(`BITBUCKET_BASE_URL should not end in /rest; using ${url.origin}${basePath}`);
  }
  if (url.protocol === "http:" && !LOOPBACK_HOSTS.has(url.hostname)) {
    warnings.push(`BITBUCKET_BASE_URL uses plain HTTP; the token is sent unencrypted to ${url.host}`);
  }
  if (url.search || url.hash) {
    warnings.push("BITBUCKET_BASE_URL query string and fragment are ignored");
  }

  return {
    config: {
      version: pkg.version,
      baseUrl: `${url.origin}${basePath}`,
      token: parsed.data.BITBUCKET_TOKEN,
      username: parsed.data.BITBUCKET_USERNAME,
      tools: parsed.data.BITBUCKET_TOOLS,
      readOnly: parsed.data.BITBUCKET_READ_ONLY === "true",
      timeout: parsed.data.BITBUCKET_TIMEOUT_MS,
      codeTimeout: parsed.data.BITBUCKET_CODE_TIMEOUT_MS,
    },
    warnings,
  };
}
