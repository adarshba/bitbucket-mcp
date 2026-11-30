import type { z } from "zod";
import type { EnvSchema } from "$schema";

type ToolSet = z.infer<typeof EnvSchema>["BITBUCKET_TOOLS"];

export type ResolvedConfig = {
  version: string;
  baseUrl: string;
  token: string;
  username?: string | undefined;
  tools: ToolSet;
  readOnly: boolean;
  timeout: number;
  codeTimeout: number;
};

export type ConfigResolutionResult = {
  config: ResolvedConfig;
  warnings: string[];
};
