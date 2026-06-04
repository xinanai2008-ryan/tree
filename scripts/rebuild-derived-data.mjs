import { execute } from "../science-kg-app/db.mjs";

const snapshotDate = new Date().toISOString().slice(0, 10);

async function main() {
  await execute(`
    INSERT IGNORE INTO knowledge_relation
      (from_node_id, to_node_id, relation_type, weight, confidence, evidence_count)
    SELECT node_id, parent_id, 'part_of', 1.00000, 0.9500, 1
    FROM knowledge_node
    WHERE parent_id IS NOT NULL
  `);

  await execute("TRUNCATE TABLE taxonomy_closure");
  await execute(`
    INSERT INTO taxonomy_closure (ancestor_id, descendant_id, depth)
    SELECT node_id, node_id, 0 FROM knowledge_node
  `);
  for (let depth = 1; depth <= 4; depth += 1) {
    await execute(`
      INSERT IGNORE INTO taxonomy_closure (ancestor_id, descendant_id, depth)
      SELECT p.ancestor_id, c.node_id, ?
      FROM taxonomy_closure p
      JOIN knowledge_node parent ON parent.node_id = p.descendant_id
      JOIN knowledge_node c ON c.parent_id = parent.node_id
      WHERE p.depth = ? - 1
    `, [depth, depth]);
  }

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

  console.log(`Derived data rebuilt for ${snapshotDate}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

