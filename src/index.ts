#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const API_BASE = "https://open.faceit.com/data/v4";
const API_KEY = process.env.FACEIT_API_KEY;

if (!API_KEY) {
  console.error("Missing FACEIT_API_KEY environment variable.");
  process.exit(1);
}

async function faceitFetch(path: string): Promise<any> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`FACEIT API error ${res.status} on ${path}: ${body}`);
  }
  return res.json();
}

const server = new McpServer({
  name: "faceit-mcp",
  version: "1.0.0",
});

// --- Tool: find player by nickname, returns player_id + basic info ---
server.tool(
  "faceit_find_player",
  "Look up a FACEIT player by their exact nickname to get their player_id and basic profile info. Use this first before other tools that require a player_id.",
  {
    nickname: z.string().describe("Exact FACEIT nickname"),
  },
  async ({ nickname }) => {
    const data = await faceitFetch(`/players?nickname=${encodeURIComponent(nickname)}`);
    return {
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    };
  }
);

// --- Tool: get player's CS2 lifetime stats ---
server.tool(
  "faceit_get_player_stats",
  "Get a player's lifetime CS2 stats on FACEIT (K/D, ADR, win rate, headshot %, etc.) using their player_id.",
  {
    player_id: z.string().describe("FACEIT player_id (get via faceit_find_player)"),
    game_id: z.string().default("cs2").describe("Game id, default 'cs2'"),
  },
  async ({ player_id, game_id }) => {
    const data = await faceitFetch(`/players/${player_id}/stats/${game_id}`);
    return {
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    };
  }
);

// --- Tool: get player's recent match history ---
server.tool(
  "faceit_get_match_history",
  "Get a player's recent CS2 match history (list of match ids, results, timestamps) on FACEIT.",
  {
    player_id: z.string().describe("FACEIT player_id"),
    game_id: z.string().default("cs2").describe("Game id, default 'cs2'"),
    limit: z.number().min(1).max(100).default(20).describe("Number of matches to return"),
    offset: z.number().min(0).default(0).describe("Pagination offset"),
  },
  async ({ player_id, game_id, limit, offset }) => {
    const data = await faceitFetch(
      `/players/${player_id}/history?game=${game_id}&offset=${offset}&limit=${limit}`
    );
    return {
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    };
  }
);

// --- Tool: get detailed stats for a specific match ---
server.tool(
  "faceit_get_match_stats",
  "Get detailed per-round, per-player stats for a specific FACEIT match (kills, ADR, KAST, headshots, rounds, etc). Use a match_id from faceit_get_match_history.",
  {
    match_id: z.string().describe("FACEIT match_id"),
  },
  async ({ match_id }) => {
    const data = await faceitFetch(`/matches/${match_id}/stats`);
    return {
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    };
  }
);

// --- Tool: get general match details (teams, competition, status) ---
server.tool(
  "faceit_get_match_details",
  "Get general details for a specific FACEIT match: teams, players, competition info, status, results.",
  {
    match_id: z.string().describe("FACEIT match_id"),
  },
  async ({ match_id }) => {
    const data = await faceitFetch(`/matches/${match_id}`);
    return {
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("FACEIT MCP server running on stdio");
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
