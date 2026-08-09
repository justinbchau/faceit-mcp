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

// --- Benchmark bands used to flag weak areas from a player's own match average ---
// weakBelow: average at/below this value is flagged as a weakness.
// Only metrics with enough sample opportunities (see MIN_OPPORTUNITIES) are considered.
const WEAKNESS_METRICS: {
  key: string;
  label: string;
  weakBelow: number;
  higherIsBetter: boolean;
  opportunityKey?: string; // if set, only average over matches where this stat was > 0
}[] = [
  { key: "K/D Ratio", label: "Kill/Death ratio", weakBelow: 0.9, higherIsBetter: true },
  { key: "ADR", label: "Average damage per round", weakBelow: 65, higherIsBetter: true },
  { key: "Headshots %", label: "Headshot percentage", weakBelow: 30, higherIsBetter: true },
  { key: "K/R Ratio", label: "Kills per round", weakBelow: 0.65, higherIsBetter: true },
  {
    key: "Match Entry Success Rate",
    label: "Entry duel success rate",
    weakBelow: 0.4,
    higherIsBetter: true,
    opportunityKey: "Entry Count",
  },
  {
    key: "Utility Damage per Round in a Match",
    label: "Utility damage per round",
    weakBelow: 5,
    higherIsBetter: true,
  },
  {
    key: "Flash Success Rate per Match",
    label: "Flash success rate",
    weakBelow: 0.15,
    higherIsBetter: true,
    opportunityKey: "Flash Count",
  },
  {
    key: "Match 1v1 Win Rate",
    label: "1v1 clutch win rate",
    weakBelow: 0.3,
    higherIsBetter: true,
    opportunityKey: "1v1Count",
  },
  {
    key: "Match 1v2 Win Rate",
    label: "1v2 clutch win rate",
    weakBelow: 0.15,
    higherIsBetter: true,
    opportunityKey: "1v2Count",
  },
];

function extractPlayerMatchStats(matchStats: any, playerId: string): Record<string, string> | undefined {
  for (const round of matchStats.rounds ?? []) {
    for (const team of round.teams ?? []) {
      const player = team.players?.find((p: any) => p.player_id === playerId);
      if (player) return player.player_stats;
    }
  }
  return undefined;
}

// --- Tool: analyze recent matches and surface weak stat areas ---
server.tool(
  "faceit_analyze_weaknesses",
  "Analyze a player's last N CS2 matches and surface which stat areas are weak relative to typical benchmarks (e.g. low ADR, low headshot %, weak entry success, weak clutch conversion). Returns only the flagged weak areas with the player's own averages — no advice on how to fix them.",
  {
    player_id: z.string().describe("FACEIT player_id"),
    game_id: z.string().default("cs2").describe("Game id, default 'cs2'"),
    num_matches: z.number().min(1).max(30).default(20).describe("Number of recent matches to analyze"),
  },
  async ({ player_id, game_id, num_matches }) => {
    const history = await faceitFetch(
      `/players/${player_id}/history?game=${game_id}&offset=0&limit=${num_matches}`
    );
    const matchIds: string[] = history.items.map((m: any) => m.match_id);

    const rows: Record<string, string>[] = [];
    for (const matchId of matchIds) {
      const matchStats = await faceitFetch(`/matches/${matchId}/stats`);
      const stats = extractPlayerMatchStats(matchStats, player_id);
      if (stats) rows.push(stats);
    }

    if (rows.length === 0) {
      return {
        content: [{ type: "text", text: JSON.stringify({ matches_analyzed: 0, weaknesses: [] }, null, 2) }],
      };
    }

    const weaknesses = WEAKNESS_METRICS.map((metric) => {
      const opportunities = metric.opportunityKey
        ? rows.filter((r) => parseFloat(r[metric.opportunityKey!]) > 0)
        : rows;
      if (opportunities.length === 0) return undefined;

      const values = opportunities
        .map((r) => parseFloat(r[metric.key]))
        .filter((v) => !Number.isNaN(v));
      if (values.length === 0) return undefined;

      const average = values.reduce((a, b) => a + b, 0) / values.length;
      const isWeak = metric.higherIsBetter ? average < metric.weakBelow : average > metric.weakBelow;
      if (!isWeak) return undefined;

      return {
        metric: metric.label,
        your_average: Math.round(average * 100) / 100,
        benchmark: metric.weakBelow,
        matches_with_opportunity: values.length,
      };
    }).filter((w): w is NonNullable<typeof w> => w !== undefined)
      .sort((a, b) => a.your_average / a.benchmark - b.your_average / b.benchmark);

    const wins = rows.filter((r) => r["Result"] === "1").length;

    const result = {
      matches_analyzed: rows.length,
      win_rate: Math.round((wins / rows.length) * 1000) / 10,
      weaknesses,
    };

    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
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
