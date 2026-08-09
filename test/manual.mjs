#!/usr/bin/env node
// Interactive manual test CLI: spawns the built MCP server and lets you
// call tools by typing "<tool_name> <json_args>" at the prompt.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.join(__dirname, "..", "build", "index.js");

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [SERVER_PATH],
  env: { ...process.env },
});
const client = new Client({ name: "faceit-mcp-manual", version: "1.0.0" });
await client.connect(transport);

const tools = await client.listTools();
console.log("Connected. Available tools:");
for (const t of tools.tools) console.log(`  ${t.name} — ${t.description}`);
console.log('\nType: <tool_name> <json_args>');
console.log('e.g.  faceit_find_player {"nickname":"ZywOo"}');
console.log('Type "exit" to quit.\n');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: "> " });
rl.prompt();
rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (trimmed === "exit" || trimmed === "quit") {
    await client.close();
    process.exit(0);
  }
  const spaceIdx = trimmed.indexOf(" ");
  const name = spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx);
  const argsStr = spaceIdx === -1 ? "{}" : trimmed.slice(spaceIdx + 1);
  try {
    const args = JSON.parse(argsStr || "{}");
    const result = await client.callTool({ name, arguments: args });
    console.log(result.content?.[0]?.text ?? JSON.stringify(result));
  } catch (err) {
    console.error("Error:", err.message);
  }
  rl.prompt();
});
