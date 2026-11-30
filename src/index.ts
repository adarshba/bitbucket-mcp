#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "$config/loader.js";
import { PROGRAM_NAME } from "$constants";
import { createServer } from "$server";

async function main(): Promise<void> {
  const { config, warnings } = loadConfig(process.env);

  for (const warning of warnings) {
    console.warn(`[${PROGRAM_NAME}] ${warning}`);
  }

  const server = createServer(config);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err: unknown) => {
  console.error(`[${PROGRAM_NAME}] Fatal error:`, err instanceof Error ? err.message : err);
  process.exit(1);
});

function shutdown(): void {
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
