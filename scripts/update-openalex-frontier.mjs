import { execute } from "../science-kg-app/db.mjs";

const OPENALEX = "https://api.openalex.org";
const snapshotDate = new Date().toISOString().slice(0, 10);
const fromDate = process.env.OPENALEX_FRONTIER_FROM || "2025-06-04";
const perPage = Number(process.env.OPENALEX_FRONTIER_PER_PAGE || "200");

function conceptCode(id) {
  return String(id || "").split("/").pop();
}

function frontierLabel(score) {
  if (score >= 80) return "frontier";
  if (score >= 60) return "rising";
  if (score >= 30) return "mature";
  return "classic";
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${url}`);
  return await response.json();
}

async function main() {
  const url = `${OPENALEX}/works?filter=from_publication_date:${fromDate}&group_by=concepts.id&per-page=${perPage}`;
  const data = await fetchJson(url);
  for (const group of data.group_by || []) {
    const code = conceptCode(group.key);
    const paperCount = Number(group.count || 0);
    const score = Math.min(100, Math.log10(paperCount + 1) * 18);
    await execute(`
      UPDATE frontier_metric_snapshot f
      JOIN knowledge_node n ON n.node_id = f.node_id
      SET
        f.paper_count_12m = ?,
        f.frontier_score = ?,
        f.frontier_label = ?
      WHERE n.code = ? AND f.snapshot_date = ?
    `, [paperCount, score, frontierLabel(score), code, snapshotDate]);
  }
  console.log(`Updated ${data.group_by?.length || 0} frontier groups`);

  await execute("DELETE FROM node_level_stat_snapshot WHERE snapshot_date = ?", [snapshotDate]);
  await execute(`
    INSERT INTO node_level_stat_snapshot
      (snapshot_date, level, total_nodes, active_nodes, deprecated_nodes, merged_nodes, frontier_nodes, rising_nodes, mature_nodes, classic_nodes)
    SELECT
      ?,
      n.level,
      COUNT(*),
      SUM(n.status = 'active'),
      SUM(n.status = 'deprecated'),
      SUM(n.status = 'merged'),
      SUM(f.frontier_label = 'frontier'),
      SUM(f.frontier_label = 'rising'),
      SUM(f.frontier_label = 'mature'),
      SUM(f.frontier_label = 'classic')
    FROM knowledge_node n
    LEFT JOIN frontier_metric_snapshot f
      ON f.node_id = n.node_id AND f.snapshot_date = ?
    GROUP BY n.level
  `, [snapshotDate, snapshotDate]);

  console.log(`Done. Snapshot date: ${snapshotDate}, from publication date: ${fromDate}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
