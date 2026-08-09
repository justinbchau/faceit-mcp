#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createFaceitServer } from "./server.js";

const API_KEY = process.env.FACEIT_API_KEY;

if (!API_KEY) {
  console.error("Missing FACEIT_API_KEY environment variable.");
  process.exit(1);
}

async function main() {
  const server = createFaceitServer(API_KEY!);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("FACEIT MCP server running on stdio");
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
