import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const API_BASE = "https://open.faceit.com/data/v4";

async function faceitFetch(apiKey: string, path: string): Promise<any> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`FACEIT API error ${res.status} on ${path}: ${body}`);
  }
  return res.json();
}

// --- Metrics compared between a player's recent-match average and their own
// FACEIT lifetime average for the same stat (from /players/{id}/stats/{game}).
// The lifetime average is real, FACEIT-computed data for that specific player —
// not an invented global benchmark — so a recent average that trails it by
// WEAKNESS_MARGIN or more represents a genuine dip from their own established level.
const WEAKNESS_MARGIN = 0.1; // flag when recent average is >=10% below lifetime average

// unit controls display formatting: "number" prints as-is, "percent_raw" appends
// "%" to a value already on a 0-100 scale, "percent_ratio" multiplies a 0-1 scale
// value by 100 before appending "%".
type MetricUnit = "number" | "percent_raw" | "percent_ratio";

const WEAKNESS_METRICS: {
  matchKey: string; // field name in a per-match player_stats blob
  lifetimeKey: string; // field name in the lifetime stats blob
  label: string;
  unit: MetricUnit;
  opportunityKey?: string; // if set, only average recent matches where this stat was > 0
}[] = [
  { matchKey: "K/D Ratio", lifetimeKey: "Average K/D Ratio", label: "Kill/Death ratio", unit: "number" },
  { matchKey: "ADR", lifetimeKey: "ADR", label: "Average damage per round", unit: "number" },
  {
    matchKey: "Headshots %",
    lifetimeKey: "Average Headshots %",
    label: "Headshot percentage",
    unit: "percent_raw",
  },
  {
    matchKey: "Match Entry Success Rate",
    lifetimeKey: "Entry Success Rate",
    label: "Entry duel success rate",
    unit: "percent_ratio",
    opportunityKey: "Entry Count",
  },
  {
    matchKey: "Utility Damage per Round in a Match",
    lifetimeKey: "Utility Damage per Round",
    label: "Utility damage per round",
    unit: "number",
  },
  {
    matchKey: "Flash Success Rate per Match",
    lifetimeKey: "Flash Success Rate",
    label: "Flash success rate",
    unit: "percent_ratio",
    opportunityKey: "Flash Count",
  },
  {
    matchKey: "Match 1v1 Win Rate",
    lifetimeKey: "1v1 Win Rate",
    label: "1v1 clutch win rate",
    unit: "percent_ratio",
    opportunityKey: "1v1Count",
  },
  {
    matchKey: "Match 1v2 Win Rate",
    lifetimeKey: "1v2 Win Rate",
    label: "1v2 clutch win rate",
    unit: "percent_ratio",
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

function formatMetricValue(value: number, unit: MetricUnit): string {
  if (unit === "percent_raw") return `${Math.round(value * 10) / 10}%`;
  if (unit === "percent_ratio") return `${Math.round(value * 1000) / 10}%`;
  return `${Math.round(value * 100) / 100}`;
}

// Builds a fresh McpServer with all FACEIT tools registered against the given API key.
// Called once per stdio process (Claude Desktop) or once per HTTP request (Vercel).
export function createFaceitServer(apiKey: string): McpServer {
  const fetchFaceit = (path: string) => faceitFetch(apiKey, path);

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
      const data = await fetchFaceit(`/players?nickname=${encodeURIComponent(nickname)}`);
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
      const data = await fetchFaceit(`/players/${player_id}/stats/${game_id}`);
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
      const data = await fetchFaceit(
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
      const data = await fetchFaceit(`/matches/${match_id}/stats`);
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
      const data = await fetchFaceit(`/matches/${match_id}`);
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    }
  );

  // --- Tool: analyze recent matches and surface weak stat areas ---
  server.tool(
    "faceit_analyze_weaknesses",
    "Compare a player's average over their last N CS2 matches against their own official FACEIT lifetime average for the same stats (K/D, ADR, headshot %, entry success, utility damage, flash success, clutch conversion). Flags stats where recent performance trails their established lifetime baseline by 10% or more — a real, personally-sourced signal of where they've been slipping, not a generic global benchmark.",
    {
      player_id: z.string().describe("FACEIT player_id"),
      game_id: z.string().default("cs2").describe("Game id, default 'cs2'"),
      num_matches: z.number().min(1).max(30).default(20).describe("Number of recent matches to analyze"),
    },
    async ({ player_id, game_id, num_matches }) => {
      const [history, lifetimeStats] = await Promise.all([
        fetchFaceit(`/players/${player_id}/history?game=${game_id}&offset=0&limit=${num_matches}`),
        fetchFaceit(`/players/${player_id}/stats/${game_id}`),
      ]);
      const lifetime: Record<string, string> = lifetimeStats.lifetime ?? {};
      const matchIds: string[] = history.items.map((m: any) => m.match_id);

      const rows: Record<string, string>[] = [];
      for (const matchId of matchIds) {
        const matchStats = await fetchFaceit(`/matches/${matchId}/stats`);
        const stats = extractPlayerMatchStats(matchStats, player_id);
        if (stats) rows.push(stats);
      }

      if (rows.length === 0) {
        return {
          content: [{ type: "text", text: `No completed matches found for player_id ${player_id}.` }],
        };
      }

      const weaknesses = WEAKNESS_METRICS.map((metric) => {
        const baseline = parseFloat(lifetime[metric.lifetimeKey]);
        if (Number.isNaN(baseline) || baseline <= 0) return undefined;

        const opportunities = metric.opportunityKey
          ? rows.filter((r) => parseFloat(r[metric.opportunityKey!]) > 0)
          : rows;
        if (opportunities.length === 0) return undefined;

        const values = opportunities
          .map((r) => parseFloat(r[metric.matchKey]))
          .filter((v) => !Number.isNaN(v));
        if (values.length === 0) return undefined;

        const recentAverage = values.reduce((a, b) => a + b, 0) / values.length;
        const pctBelowBaseline = (baseline - recentAverage) / baseline;
        if (pctBelowBaseline < WEAKNESS_MARGIN) return undefined;

        return {
          label: metric.label,
          unit: metric.unit,
          recentAverage,
          baseline,
          pctBelowBaseline,
          matchesWithOpportunity: values.length,
        };
      }).filter((w): w is NonNullable<typeof w> => w !== undefined)
        .sort((a, b) => b.pctBelowBaseline - a.pctBelowBaseline);

      const wins = rows.filter((r) => r["Result"] === "1").length;
      const recentWinRate = Math.round((wins / rows.length) * 1000) / 10;
      const lifetimeWinRate = parseFloat(lifetime["Win Rate %"]);

      const lines: string[] = [];
      lines.push(`Weakness analysis — last ${rows.length} matches`);
      lines.push(
        `Win rate: ${recentWinRate}% recent vs ${Number.isNaN(lifetimeWinRate) ? "n/a" : `${lifetimeWinRate}%`} lifetime`
      );
      lines.push("");

      if (weaknesses.length === 0) {
        lines.push(`No stats trailing your lifetime average by ${WEAKNESS_MARGIN * 100}%+ in this window.`);
      } else {
        weaknesses.forEach((w, i) => {
          lines.push(
            `${i + 1}. ${w.label}: ${formatMetricValue(w.recentAverage, w.unit)} recent vs ${formatMetricValue(
              w.baseline,
              w.unit
            )} lifetime — ${Math.round(w.pctBelowBaseline * 1000) / 10}% below your baseline (${
              w.matchesWithOpportunity
            } matches)`
          );
        });
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
      };
    }
  );

  // --- Tool: analyze a single match against a pro/reference player's benchmark ---
  server.tool(
    "faceit_analyze_match_vs_pro",
    "Analyze one CS2 match and surface which stat areas were weakest compared to a pro or reference player's FACEIT lifetime average (defaults to donk666). Ranks the metrics with the largest relative shortfall against the pro's benchmark - a way to see what to look into from that specific match, not general advice on how to fix it.",
    {
      match_id: z.string().describe("FACEIT match_id to analyze"),
      player_id: z.string().describe("FACEIT player_id whose performance in this match to analyze"),
      pro_nickname: z.string().default("donk666").describe("Nickname of the pro/reference player to benchmark against"),
      game_id: z.string().default("cs2").describe("Game id, default 'cs2'"),
      top_n: z.number().min(1).max(8).default(3).describe("Number of weakest areas to return"),
    },
    async ({ match_id, player_id, pro_nickname, game_id, top_n }) => {
      const [matchStats, proPlayer] = await Promise.all([
        fetchFaceit(`/matches/${match_id}/stats`),
        fetchFaceit(`/players?nickname=${encodeURIComponent(pro_nickname)}`),
      ]);

      const playerMatchStats = extractPlayerMatchStats(matchStats, player_id);
      if (!playerMatchStats) {
        return {
          content: [{ type: "text", text: `player_id ${player_id} not found in match ${match_id}.` }],
        };
      }

      const proStats = await fetchFaceit(`/players/${proPlayer.player_id}/stats/${game_id}`);
      const proLifetime: Record<string, string> = proStats.lifetime ?? {};

      const weakestAreas = WEAKNESS_METRICS.map((metric) => {
        const proBenchmark = parseFloat(proLifetime[metric.lifetimeKey]);
        if (Number.isNaN(proBenchmark) || proBenchmark <= 0) return undefined;

        if (metric.opportunityKey && !(parseFloat(playerMatchStats[metric.opportunityKey]) > 0)) return undefined;

        const yourValue = parseFloat(playerMatchStats[metric.matchKey]);
        if (Number.isNaN(yourValue)) return undefined;

        const pctBelowPro = (proBenchmark - yourValue) / proBenchmark;
        if (pctBelowPro <= 0) return undefined; // matched or beat the pro's benchmark on this stat

        return {
          label: metric.label,
          unit: metric.unit,
          yourValue,
          proBenchmark,
          pctBelowPro,
        };
      }).filter((w): w is NonNullable<typeof w> => w !== undefined)
        .sort((a, b) => b.pctBelowPro - a.pctBelowPro)
        .slice(0, top_n);

      const lines: string[] = [];
      lines.push(`Match ${match_id} — weakest areas vs ${pro_nickname} (pro reference)`);
      lines.push("");

      if (weakestAreas.length === 0) {
        lines.push(`No stats trailed ${pro_nickname}'s benchmark in this match.`);
      } else {
        weakestAreas.forEach((w, i) => {
          lines.push(
            `${i + 1}. ${w.label}: ${formatMetricValue(w.yourValue, w.unit)} you vs ${formatMetricValue(
              w.proBenchmark,
              w.unit
            )} pro — ${Math.round(w.pctBelowPro * 1000) / 10}% below pro`
          );
        });
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
      };
    }
  );

  return server;
}
