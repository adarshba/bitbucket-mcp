#!/usr/bin/env node

import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { loadConfig } from "$config/loader.js";
import { PROGRAM_NAME } from "$constants";
import { createServer } from "$server";

function main(): void {
  const { config, warnings } = loadConfig(process.env);

  for (const warning of warnings) {
    console.warn(`[${PROGRAM_NAME}] ${warning}`);
  }

  const handle = serveStdio(() => createServer(config), {
    onerror: (err) => {
      console.error(`[${PROGRAM_NAME}] ${err.stack ?? err.message}`);
    },
  });

  function shutdown(): void {
    void handle.close().finally(() => process.exit(0));
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

try {
  main();
} catch (err: unknown) {
  console.error(`[${PROGRAM_NAME}] Fatal error:`, err instanceof Error ? err.message : err);
  process.exit(1);
}
