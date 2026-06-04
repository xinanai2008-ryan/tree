import { execute, sqlValue } from "../science-kg-app/db.mjs";

const OPENALEX = "https://api.openalex.org";
const snapshotDate = new Date().toISOString().slice(0, 10);
const maxPages = Number(process.env.OPENALEX_TOPIC_PAGES || "23");
const perPage = Number(process.env.OPENALEX_TOPIC_PER_PAGE || "200");
const chunkSize = Number(process.env.IMPORT_CHUNK_SIZE || "200");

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

function chunk(items, size = chunkSize) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${url}`);
  return await response.json();
}

async function getNodeIds(codes) {
  const result = new Map();
  for (const part of chunk([...codes], 500)) {
    const out = await execute(`
      SELECT code, node_id
      FROM knowledge_node
      WHERE code IN (${part.map(sqlValue).join(",")})
    `);
    for (const line of out.trim().split("\n").filter(Boolean)) {
      const [code, nodeId] = line.split("\t");
      result.set(code, Number(nodeId));
    }
  }
  return result;
}

async function getDocumentIds(codes) {
  const result = new Map();
  for (const part of chunk([...codes], 500)) {
    const out = await execute(`
      SELECT external_id, document_id
      FROM source_document
      WHERE source_type = 'webpage' AND external_id IN (${part.map(sqlValue).join(",")})
    `);
    for (const line of out.trim().split("\n").filter(Boolean)) {
      const [code, documentId] = line.split("\t");
      result.set(code, Number(documentId));
    }
  }
  return result;
}

async function insertNodes(nodes, nodeIds) {
  for (const part of chunk(nodes)) {
    const values = part.map((node) => {
      const parentId = node.parentCode ? nodeIds.get(node.parentCode) || null : null;
      return [
        node.level,
        parentId,
        node.code,
        node.name,
        normalizeName(node.name),
        node.description || null,
        "en",
        0.98
      ];
    }).map((row) => `(${row.map(sqlValue).join(",")})`).join(",");

    await execute(`
      INSERT INTO knowledge_node
        (level, parent_id, code, canonical_name, normalized_name, description, language, source_confidence)
      VALUES ${values}
      ON DUPLICATE KEY UPDATE
        level = VALUES(level),
        parent_id = VALUES(parent_id),
        canonical_name = VALUES(canonical_name),
        normalized_name = VALUES(normalized_name),
        description = COALESCE(VALUES(description), description),
        updated_at = CURRENT_TIMESTAMP
    `);
  }
}

async function insertSources(nodes) {
  for (const part of chunk(nodes)) {
    const values = part.map((node) => [
      "webpage",
      node.code,
      `OpenAlex topic hierarchy: ${node.name}`,
      node.description || null,
      node.url || null,
      snapshotDate,
      Number(snapshotDate.slice(0, 4)),
      Number(node.worksCount || 0)
    ]).map((row) => `(${row.map(sqlValue).join(",")})`).join(",");

    await execute(`
      INSERT INTO source_document
        (source_type, external_id, title, abstract, url, published_date, published_year, citation_count)
      VALUES ${values}
      ON DUPLICATE KEY UPDATE
        title = VALUES(title),
        abstract = VALUES(abstract),
        url = VALUES(url),
        citation_count = VALUES(citation_count),
        updated_at = CURRENT_TIMESTAMP
    `);
  }
}

async function insertEvidence(nodes, nodeIds, documentIds) {
  const rows = nodes
    .map((node) => ({
      nodeId: nodeIds.get(node.code),
      documentId: documentIds.get(node.code),
      text: `OpenAlex works_count=${node.worksCount || 0}; cited_by_count=${node.citedByCount || 0}`
    }))
    .filter((row) => row.nodeId && row.documentId);

  for (const part of chunk(rows)) {
    const values = part.map((row) => [
      row.nodeId,
      row.documentId,
      "classification",
      1,
      row.text
    ]).map((row) => `(${row.map(sqlValue).join(",")})`).join(",");

    await execute(`
      INSERT IGNORE INTO node_evidence
        (node_id, document_id, evidence_type, relevance_score, extracted_text)
      VALUES ${values}
    `);
  }
}

async function insertFrontier(nodes, nodeIds) {
  const rows = nodes
    .map((node) => {
      const score = scoreFromCount(node.worksCount || 0);
      return {
        nodeId: nodeIds.get(node.code),
        citationVelocity: Number(node.citedByCount || 0),
        score,
        label: frontierLabel(score)
      };
    })
    .filter((row) => row.nodeId);

  for (const part of chunk(rows)) {
    const values = part.map((row) => [
      row.nodeId,
      snapshotDate,
      0,
      row.citationVelocity,
      row.score,
      row.label
    ]).map((row) => `(${row.map(sqlValue).join(",")})`).join(",");

    await execute(`
      INSERT INTO frontier_metric_snapshot
        (node_id, snapshot_date, paper_count_12m, citation_velocity, frontier_score, frontier_label)
      VALUES ${values}
      ON DUPLICATE KEY UPDATE
        citation_velocity = GREATEST(citation_velocity, VALUES(citation_velocity)),
        frontier_score = GREATEST(frontier_score, VALUES(frontier_score)),
        frontier_label = VALUES(frontier_label)
    `);
  }
}

async function insertRelations(nodes, nodeIds) {
  const rows = nodes
    .filter((node) => node.parentCode)
    .map((node) => ({
      fromNodeId: nodeIds.get(node.code),
      toNodeId: nodeIds.get(node.parentCode)
    }))
    .filter((row) => row.fromNodeId && row.toNodeId);

  for (const part of chunk(rows)) {
    const values = part.map((row) => [
      row.fromNodeId,
      row.toNodeId,
      "part_of",
      1,
      0.98,
      1
    ]).map((row) => `(${row.map(sqlValue).join(",")})`).join(",");

    await execute(`
      INSERT IGNORE INTO knowledge_relation
        (from_node_id, to_node_id, relation_type, weight, confidence, evidence_count)
      VALUES ${values}
    `);
  }
}

async function updateRecentTopicCounts() {
  const fromDate = process.env.OPENALEX_FRONTIER_FROM || "2025-06-04";
  const url = `${OPENALEX}/works?filter=from_publication_date:${fromDate}&group_by=topics.id&per-page=200`;
  const data = await fetchJson(url);
  for (const group of data.group_by || []) {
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
    `, [paperCount, score, frontierLabel(score), idPart(group.key), snapshotDate]);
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
  const domains = new Map();
  const fields = new Map();
  const subfields = new Map();
  const topics = new Map();

  for (let page = 1; page <= maxPages; page += 1) {
    const data = await fetchJson(`${OPENALEX}/topics?per-page=${perPage}&page=${page}`);
    for (const topic of data.results || []) {
      const domainCode = `OA_DOMAIN_${idPart(topic.domain?.id)}`;
      const fieldCode = `OA_FIELD_${idPart(topic.field?.id)}`;
      const subfieldCode = `OA_SUBFIELD_${idPart(topic.subfield?.id)}`;
      const topicCode = idPart(topic.id);

      domains.set(domainCode, {
        level: 1,
        code: domainCode,
        name: topic.domain.display_name,
        description: "OpenAlex domain",
        url: topic.domain.id,
        worksCount: 0,
        citedByCount: 0
      });
      fields.set(fieldCode, {
        level: 2,
        code: fieldCode,
        name: topic.field.display_name,
        description: "OpenAlex field",
        url: topic.field.id,
        parentCode: domainCode,
        worksCount: 0,
        citedByCount: 0
      });
      subfields.set(subfieldCode, {
        level: 3,
        code: subfieldCode,
        name: topic.subfield.display_name,
        description: "OpenAlex subfield",
        url: topic.subfield.id,
        parentCode: fieldCode,
        worksCount: 0,
        citedByCount: 0
      });
      topics.set(topicCode, {
        level: 4,
        code: topicCode,
        name: topic.display_name,
        description: topic.description,
        url: topic.id,
        parentCode: subfieldCode,
        worksCount: topic.works_count,
        citedByCount: topic.cited_by_count
      });
    }
    console.log(`Fetched OpenAlex topics page ${page}/${maxPages}`);
    if (!data.results?.length) break;
  }

  const allDomains = [...domains.values()];
  const allFields = [...fields.values()];
  const allSubfields = [...subfields.values()];
  const allTopics = [...topics.values()];
  const allNodes = [...allDomains, ...allFields, ...allSubfields, ...allTopics];

  let nodeIds = new Map();
  await insertNodes(allDomains, nodeIds);
  nodeIds = await getNodeIds(allDomains.map((node) => node.code));
  await insertNodes(allFields, nodeIds);
  nodeIds = await getNodeIds([...allDomains, ...allFields].map((node) => node.code));
  await insertNodes(allSubfields, nodeIds);
  nodeIds = await getNodeIds([...allDomains, ...allFields, ...allSubfields].map((node) => node.code));
  await insertNodes(allTopics, nodeIds);
  nodeIds = await getNodeIds(allNodes.map((node) => node.code));
  console.log(`Upserted ${allNodes.length} hierarchy nodes`);

  await insertSources(allNodes);
  const documentIds = await getDocumentIds(allNodes.map((node) => node.code));
  await insertEvidence(allNodes, nodeIds, documentIds);
  await insertFrontier(allNodes, nodeIds);
  await insertRelations(allNodes, nodeIds);
  await updateRecentTopicCounts();
  await rebuildDerivedData();

  console.log(`Done. Domains=${allDomains.length}, fields=${allFields.length}, subfields=${allSubfields.length}, topics=${allTopics.length}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

