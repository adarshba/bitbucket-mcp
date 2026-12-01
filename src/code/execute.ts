import type { ExecuteInput } from "$types";
import { z } from "zod";
import type { BitbucketClient } from "$client/bitbucket.js";
import { runSandbox } from "$code/sandbox.js";
import { format } from "$code/truncate.js";
import { RequestSchema } from "$schema";

export function createExecuteHandler(client: BitbucketClient, timeout: number, readOnly: boolean) {
  function request(args: unknown, signal: AbortSignal): Promise<unknown> {
    const parsed = RequestSchema.safeParse(args);
    if (!parsed.success) {
      return Promise.reject(new Error(`Invalid bitbucket.request options: ${z.prettifyError(parsed.error)}`));
    }
    if (readOnly && parsed.data.method !== "GET") {
      return Promise.reject(
        new Error(`${parsed.data.method} ${parsed.data.path} refused: BITBUCKET_READ_ONLY is true`),
      );
    }
    return client.request(parsed.data, signal);
  }

  return async (input: ExecuteInput): Promise<string> => {
    const outcome = await runSandbox({ code: input.code, timeout, functions: { "bitbucket.request": request } });
    return format(outcome, input.truncate ?? true);
  };
}
