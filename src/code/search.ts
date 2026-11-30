import type { SearchInput } from "$types";
import { runSandbox } from "$code/sandbox.js";
import { format } from "$code/truncate.js";
import bundled from "$spec" with { type: "json" };

export function createSearchHandler(timeout: number) {
  let spec: string | undefined;

  return async (input: SearchInput): Promise<string> => {
    spec ??= JSON.stringify(bundled);
    const outcome = await runSandbox({ code: input.code, timeout, globals: { spec } });
    return format(outcome, input.truncate ?? true);
  };
}
