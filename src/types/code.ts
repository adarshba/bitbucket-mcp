export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

type HostFunction = (args: unknown, signal: AbortSignal) => Promise<unknown>;

export type SandboxOptions = {
  code: string;
  timeout: number;
  globals?: Record<string, string>;
  functions?: Record<string, HostFunction>;
};

export type SandboxOutcome = { result: Json; logs: string[] } | { error: string; logs: string[] };
