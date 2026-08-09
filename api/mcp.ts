import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createFaceitServer } from "../src/server.js";

// Vercel serverless function: exposes the FACEIT MCP server over the MCP
// Streamable HTTP transport so it can be added to claude.ai as a custom
// connector. Each invocation builds a fresh server/transport pair in
// stateless mode (sessionIdGenerator: undefined) since serverless functions
// don't share memory between requests.
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const apiKey = process.env.FACEIT_API_KEY;
  if (!apiKey) {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Server is not configured with FACEIT_API_KEY." }));
    return;
  }

  const accessToken = process.env.MCP_ACCESS_TOKEN;
  if (accessToken) {
    const authHeader = req.headers["authorization"];
    if (authHeader !== `Bearer ${accessToken}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
  }

  try {
    const server = createFaceitServer(apiKey);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, (req as any).body);
  } catch (err) {
    console.error("MCP request error:", err);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Internal server error" }));
    }
  }
}
