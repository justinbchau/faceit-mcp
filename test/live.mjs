#!/usr/bin/env node
// Live integration test: spawns the built MCP server and calls each tool
// against the real FACEIT API. Requires FACEIT_API_KEY in the environment.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.join(__dirname, "..", "build", "index.js");

// A well-known, long-standing public FACEIT player used only as a fixture
// for read-only lookups.
const TEST_NICKNAME = "ZywOo";

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    console.log(`PASS: ${name}`);
    passed++;
  } else {
    console.log(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
    failed++;
  }
}

function parseToolText(result) {
  const text = result?.content?.[0]?.text;
  return text ? JSON.parse(text) : undefined;
}

async function main() {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH],
    env: { ...process.env },
  });
  const client = new Client({ name: "faceit-mcp-live-test", version: "1.0.0" });
  await client.connect(transport);

  try {
    const tools = await client.listTools();
    check(
      "server lists all 7 tools",
      tools.tools.length === 7,
      `got ${tools.tools.length}: ${tools.tools.map((t) => t.name).join(", ")}`
    );

    // 1. find player
    const findResult = await client.callTool({
      name: "faceit_find_player",
      arguments: { nickname: TEST_NICKNAME },
    });
    const player = parseToolText(findResult);
    check("faceit_find_player returns player_id", !!player?.player_id, JSON.stringify(player));
    const playerId = player?.player_id;

    if (!playerId) {
      throw new Error("Cannot continue live tests without a valid player_id");
    }

    // 2. player stats
    const statsResult = await client.callTool({
      name: "faceit_get_player_stats",
      arguments: { player_id: playerId, game_id: "cs2" },
    });
    const stats = parseToolText(statsResult);
    check(
      "faceit_get_player_stats returns lifetime stats",
      !!stats?.lifetime,
      JSON.stringify(stats).slice(0, 200)
    );

    // 3. match history
    const historyResult = await client.callTool({
      name: "faceit_get_match_history",
      arguments: { player_id: playerId, game_id: "cs2", limit: 5 },
    });
    const history = parseToolText(historyResult);
    const matches = history?.items ?? [];
    check("faceit_get_match_history returns items", Array.isArray(matches) && matches.length > 0, JSON.stringify(history).slice(0, 200));

    const matchId = matches[0]?.match_id;

    if (matchId) {
      // 4. match details
      const detailsResult = await client.callTool({
        name: "faceit_get_match_details",
        arguments: { match_id: matchId },
      });
      const details = parseToolText(detailsResult);
      check("faceit_get_match_details returns match_id", details?.match_id === matchId, JSON.stringify(details).slice(0, 200));

      // 5. match stats
      const matchStatsResult = await client.callTool({
        name: "faceit_get_match_stats",
        arguments: { match_id: matchId },
      });
      const matchStats = parseToolText(matchStatsResult);
      check("faceit_get_match_stats returns rounds", Array.isArray(matchStats?.rounds) && matchStats.rounds.length > 0, JSON.stringify(matchStats).slice(0, 200));
    } else {
      console.log("SKIP: no matches found for test player, skipping match detail/stats checks");
    }

    // 6. weakness analysis
    const weaknessResult = await client.callTool({
      name: "faceit_analyze_weaknesses",
      arguments: { player_id: playerId, game_id: "cs2", num_matches: 5 },
    });
    const weaknessAnalysis = parseToolText(weaknessResult);
    check(
      "faceit_analyze_weaknesses returns analysis",
      typeof weaknessAnalysis?.matches_analyzed === "number" && Array.isArray(weaknessAnalysis?.weaknesses),
      JSON.stringify(weaknessAnalysis).slice(0, 200)
    );

    // 7. single-match analysis vs a pro reference player
    if (matchId) {
      const vsProResult = await client.callTool({
        name: "faceit_analyze_match_vs_pro",
        arguments: { match_id: matchId, player_id: playerId, pro_nickname: "donk666" },
      });
      const vsPro = parseToolText(vsProResult);
      check(
        "faceit_analyze_match_vs_pro returns analysis",
        vsPro?.match_id === matchId && Array.isArray(vsPro?.weakest_areas),
        JSON.stringify(vsPro).slice(0, 200)
      );
    } else {
      console.log("SKIP: no matches found for test player, skipping match-vs-pro check");
    }
  } finally {
    await client.close();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("Live test run errored:", err);
  process.exit(1);
});
