import { execute, sqlValue } from "../science-kg-app/db.mjs";

const OPENALEX = "https://api.openalex.org";
const snapshotDate = new Date().toISOString().slice(0, 10);
const maxPages = Number(process.env.OPENALEX_CONCEPT_PAGES || "20");
const perPage = Number(process.env.OPENALEX_PER_PAGE || "200");

function conceptCode(id) {
  return String(id || "").split("/").pop();
}

function normalizeName(name) {
  return String(name || "").trim().toLowerCase();
}

function mapLevel(openAlexLevel) {
  return Math.min(4, Math.max(1, Number(openAlexLevel) + 1));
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

async function importConcept(concept) {
  const code = conceptCode(concept.id);
  const parentCode = concept.ancestors?.length ? conceptCode(concept.ancestors.at(-1).id) : null;
  const parentLookup = parentCode
    ? `(SELECT node_id FROM knowledge_node WHERE code = ${sqlValue(parentCode)} LIMIT 1)`
    : "NULL";

  await execute(`
    INSERT INTO knowledge_node
      (level, parent_id, code, canonical_name, normalized_name, description, language, source_confidence)
    VALUES
      (${mapLevel(concept.level)}, ${parentLookup}, ?, ?, ?, ?, 'en', 0.9500)
    ON DUPLICATE KEY UPDATE
      level = VALUES(level),
      parent_id = VALUES(parent_id),
      canonical_name = VALUES(canonical_name),
      normalized_name = VALUES(normalized_name),
      description = VALUES(description),
      updated_at = CURRENT_TIMESTAMP
  `, [code, concept.display_name, normalizeName(concept.display_name), concept.description || null]);

  const node = await execute("SELECT node_id FROM knowledge_node WHERE code = ?", [code]);
  const nodeId = Number(node.trim());

  const worksCount = Number(concept.works_count || 0);
  const citedByCount = Number(concept.cited_by_count || 0);
  const recent = Array.isArray(concept.counts_by_year) ? concept.counts_by_year.slice(0, 2) : [];
  const paperCount12m = recent.reduce((sum, item) => sum + Number(item.works_count || 0), 0);
  const citationVelocity = recent.reduce((sum, item) => sum + Number(item.cited_by_count || 0), 0);
  const frontierScore = Math.min(100, Math.log10(paperCount12m + 1) * 15 + Math.log10(citationVelocity + 1) * 8);

  await execute(`
    INSERT INTO source_document
      (source_type, external_id, title, abstract, url, published_date, published_year, citation_count)
    VALUES
      ('webpage', ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      title = VALUES(title),
      abstract = VALUES(abstract),
      url = VALUES(url),
      citation_count = VALUES(citation_count),
      updated_at = CURRENT_TIMESTAMP
  `, [
    code,
    `OpenAlex concept: ${concept.display_name}`,
    concept.description || null,
    concept.id,
    snapshotDate,
    Number(snapshotDate.slice(0, 4)),
    worksCount
  ]);

  const doc = await execute("SELECT document_id FROM source_document WHERE source_type = 'webpage' AND external_id = ?", [code]);
  const documentId = Number(doc.trim());

  await execute(`
    INSERT IGNORE INTO node_evidence
      (node_id, document_id, evidence_type, relevance_score, extracted_text)
    VALUES
      (?, ?, 'mention', 1.00000, ?)
  `, [nodeId, documentId, `OpenAlex works_count=${worksCount}; cited_by_count=${citedByCount}`]);

  await execute(`
    INSERT INTO frontier_metric_snapshot
      (node_id, snapshot_date, paper_count_12m, paper_growth_12m, citation_velocity, frontier_score, frontier_label)
    VALUES
      (?, ?, ?, NULL, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      paper_count_12m = VALUES(paper_count_12m),
      citation_velocity = VALUES(citation_velocity),
      frontier_score = VALUES(frontier_score),
      frontier_label = VALUES(frontier_label)
  `, [nodeId, snapshotDate, paperCount12m, citationVelocity, frontierScore, frontierLabel(frontierScore)]);

  for (const ancestor of concept.ancestors || []) {
    const ancestorCode = conceptCode(ancestor.id);
    await execute(`
      INSERT IGNORE INTO knowledge_relation
        (from_node_id, to_node_id, relation_type, weight, confidence, evidence_count)
      SELECT ?, node_id, 'part_of', 1.00000, 0.9000, 1
      FROM knowledge_node
      WHERE code = ?
    `, [nodeId, ancestorCode]);
  }
}

async function rebuildClosureAndStats() {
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
}

async function main() {
  for (let page = 1; page <= maxPages; page += 1) {
    const url = `${OPENALEX}/concepts?per-page=${perPage}&page=${page}&select=id,display_name,level,description,works_count,cited_by_count,ancestors,counts_by_year,updated_date`;
    const data = await fetchJson(url);
    for (const concept of data.results || []) {
      await importConcept(concept);
    }
    console.log(`Imported OpenAlex concepts page ${page}/${maxPages}`);
  }

  await rebuildClosureAndStats();
  console.log(`Done. Snapshot date: ${snapshotDate}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
