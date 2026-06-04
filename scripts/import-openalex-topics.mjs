import { execute } from "../science-kg-app/db.mjs";

const OPENALEX = "https://api.openalex.org";
const snapshotDate = new Date().toISOString().slice(0, 10);
const maxPages = Number(process.env.OPENALEX_TOPIC_PAGES || "23");
const perPage = Number(process.env.OPENALEX_TOPIC_PER_PAGE || "200");

function normalizeName(name) {
  return String(name || "").trim().toLowerCase();
}

function idPart(id) {
  return String(id || "").split("/").pop();
}

function frontierLabel(score) {
  if (score >= 80) return "frontier";
  if (score >= 60) return "rising";
  if (score >= 30) return "mature";
  return "classic";
}

function scoreFromCount(count) {
  return Math.min(100, Math.log10(Number(count || 0) + 1) * 18);
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${url}`);
  return await response.json();
}

async function upsertNode({ level, code, name, description, parentCode }) {
  let parentId = null;
  if (parentCode) {
    const parentOut = await execute("SELECT node_id FROM knowledge_node WHERE code = ? LIMIT 1", [parentCode]);
    parentId = parentOut.trim() ? Number(parentOut.trim()) : null;
  }

  await execute(`
    INSERT INTO knowledge_node
      (level, parent_id, code, canonical_name, normalized_name, description, language, source_confidence)
    VALUES
      (?, ?, ?, ?, ?, ?, 'en', 0.9800)
    ON DUPLICATE KEY UPDATE
      level = VALUES(level),
      parent_id = VALUES(parent_id),
      canonical_name = VALUES(canonical_name),
      normalized_name = VALUES(normalized_name),
      description = COALESCE(VALUES(description), description),
      updated_at = CURRENT_TIMESTAMP
  `, [level, parentId, code, name, normalizeName(name), description || null]);

  const out = await execute("SELECT node_id FROM knowledge_node WHERE code = ?", [code]);
  return Number(out.trim());
}

async function upsertEvidenceAndSnapshot({ nodeId, code, name, description, url, worksCount, citedByCount }) {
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
    `OpenAlex topic hierarchy: ${name}`,
    description || null,
    url,
    snapshotDate,
    Number(snapshotDate.slice(0, 4)),
    Number(worksCount || 0)
  ]);

  const docOut = await execute("SELECT document_id FROM source_document WHERE source_type = 'webpage' AND external_id = ?", [code]);
  const documentId = Number(docOut.trim());
  await execute(`
    INSERT IGNORE INTO node_evidence
      (node_id, document_id, evidence_type, relevance_score, extracted_text)
    VALUES
      (?, ?, 'classification', 1.00000, ?)
  `, [nodeId, documentId, `OpenAlex works_count=${worksCount || 0}; cited_by_count=${citedByCount || 0}`]);

  const score = scoreFromCount(worksCount);
  await execute(`
    INSERT INTO frontier_metric_snapshot
      (node_id, snapshot_date, paper_count_12m, citation_velocity, frontier_score, frontier_label)
    VALUES
      (?, ?, 0, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      citation_velocity = GREATEST(citation_velocity, VALUES(citation_velocity)),
      frontier_score = GREATEST(frontier_score, VALUES(frontier_score)),
      frontier_label = VALUES(frontier_label)
  `, [nodeId, snapshotDate, Number(citedByCount || 0), score, frontierLabel(score)]);
}

async function importTopic(topic) {
  const domainCode = `OA_DOMAIN_${idPart(topic.domain?.id)}`;
  const fieldCode = `OA_FIELD_${idPart(topic.field?.id)}`;
  const subfieldCode = `OA_SUBFIELD_${idPart(topic.subfield?.id)}`;
  const topicCode = idPart(topic.id);

  const domainNodeId = await upsertNode({
    level: 1,
    code: domainCode,
    name: topic.domain.display_name,
    description: "OpenAlex domain",
    parentCode: null
  });
  const fieldNodeId = await upsertNode({
    level: 2,
    code: fieldCode,
    name: topic.field.display_name,
    description: "OpenAlex field",
    parentCode: domainCode
  });
  const subfieldNodeId = await upsertNode({
    level: 3,
    code: subfieldCode,
    name: topic.subfield.display_name,
    description: "OpenAlex subfield",
    parentCode: fieldCode
  });
  const topicNodeId = await upsertNode({
    level: 4,
    code: topicCode,
    name: topic.display_name,
    description: topic.description,
    parentCode: subfieldCode
  });

  await upsertEvidenceAndSnapshot({
    nodeId: domainNodeId,
    code: domainCode,
    name: topic.domain.display_name,
    description: "OpenAlex domain",
    url: topic.domain.id,
    worksCount: 0,
    citedByCount: 0
  });
  await upsertEvidenceAndSnapshot({
    nodeId: fieldNodeId,
    code: fieldCode,
    name: topic.field.display_name,
    description: "OpenAlex field",
    url: topic.field.id,
    worksCount: 0,
    citedByCount: 0
  });
  await upsertEvidenceAndSnapshot({
    nodeId: subfieldNodeId,
    code: subfieldCode,
    name: topic.subfield.display_name,
    description: "OpenAlex subfield",
    url: topic.subfield.id,
    worksCount: 0,
    citedByCount: 0
  });
  await upsertEvidenceAndSnapshot({
    nodeId: topicNodeId,
    code: topicCode,
    name: topic.display_name,
    description: topic.description,
    url: topic.id,
    worksCount: topic.works_count,
    citedByCount: topic.cited_by_count
  });

  await execute(`
    INSERT IGNORE INTO knowledge_relation
      (from_node_id, to_node_id, relation_type, weight, confidence, evidence_count)
    VALUES
      (?, ?, 'part_of', 1.00000, 0.9800, 1),
      (?, ?, 'part_of', 1.00000, 0.9800, 1),
      (?, ?, 'part_of', 1.00000, 0.9800, 1)
  `, [fieldNodeId, domainNodeId, subfieldNodeId, fieldNodeId, topicNodeId, subfieldNodeId]);
}

async function updateRecentTopicCounts() {
  const fromDate = process.env.OPENALEX_FRONTIER_FROM || "2025-06-04";
  const url = `${OPENALEX}/works?filter=from_publication_date:${fromDate}&group_by=topics.id&per-page=200`;
  const data = await fetchJson(url);
  for (const group of data.group_by || []) {
    const code = idPart(group.key);
    const paperCount = Number(group.count || 0);
    const score = scoreFromCount(paperCount);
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
  console.log(`Updated ${data.group_by?.length || 0} recent topic frontier groups`);
}

async function rebuildDerivedData() {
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
    const url = `${OPENALEX}/topics?per-page=${perPage}&page=${page}`;
    const data = await fetchJson(url);
    for (const topic of data.results || []) {
      await importTopic(topic);
    }
    console.log(`Imported OpenAlex topics page ${page}/${maxPages}`);
    if (!data.results?.length) break;
  }
  await updateRecentTopicCounts();
  await rebuildDerivedData();
  console.log(`Done. Snapshot date: ${snapshotDate}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
