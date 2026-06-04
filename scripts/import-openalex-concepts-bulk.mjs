import { execute, sqlValue } from "../science-kg-app/db.mjs";

const OPENALEX = "https://api.openalex.org";
const snapshotDate = new Date().toISOString().slice(0, 10);
const perPage = Number(process.env.OPENALEX_PER_PAGE || "200");
const configuredPages = Number(process.env.OPENALEX_CONCEPT_PAGES || "0");
const chunkSize = Number(process.env.IMPORT_CHUNK_SIZE || "200");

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

function scoreFromWorks(worksCount) {
  return Math.min(100, Math.log10(Number(worksCount || 0) + 1) * 15);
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

async function insertNodes(concepts) {
  for (const part of chunk(concepts)) {
    const values = part.map((concept) => [
      mapLevel(concept.level),
      null,
      conceptCode(concept.id),
      concept.display_name,
      normalizeName(concept.display_name),
      concept.description || null,
      "en",
      0.95
    ]).map((row) => `(${row.map(sqlValue).join(",")})`).join(",");

    await execute(`
      INSERT INTO knowledge_node
        (level, parent_id, code, canonical_name, normalized_name, description, language, source_confidence)
      VALUES ${values}
      ON DUPLICATE KEY UPDATE
        level = VALUES(level),
        canonical_name = VALUES(canonical_name),
        normalized_name = VALUES(normalized_name),
        description = VALUES(description),
        updated_at = CURRENT_TIMESTAMP
    `);
  }
}

async function insertSources(concepts) {
  for (const part of chunk(concepts)) {
    const values = part.map((concept) => {
      const code = conceptCode(concept.id);
      return [
        "webpage",
        code,
        `OpenAlex concept: ${concept.display_name}`,
        concept.description || null,
        concept.id,
        snapshotDate,
        Number(snapshotDate.slice(0, 4)),
        Number(concept.works_count || 0)
      ];
    }).map((row) => `(${row.map(sqlValue).join(",")})`).join(",");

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

async function insertEvidence(concepts, nodeIds, documentIds) {
  const rows = concepts
    .map((concept) => {
      const code = conceptCode(concept.id);
      return {
        nodeId: nodeIds.get(code),
        documentId: documentIds.get(code),
        text: `OpenAlex works_count=${Number(concept.works_count || 0)}; cited_by_count=${Number(concept.cited_by_count || 0)}`
      };
    })
    .filter((row) => row.nodeId && row.documentId);

  for (const part of chunk(rows)) {
    const values = part.map((row) => [
      row.nodeId,
      row.documentId,
      "mention",
      1,
      row.text
    ]).map((row) => `(${row.map(sqlValue).join(",")})`).join(",");

    await execute(`
      INSERT INTO node_evidence
        (node_id, document_id, evidence_type, relevance_score, extracted_text)
      VALUES ${values}
      ON DUPLICATE KEY UPDATE
        relevance_score = VALUES(relevance_score),
        extracted_text = VALUES(extracted_text)
    `);
  }
}

async function insertFrontier(concepts, nodeIds) {
  const rows = concepts
    .map((concept) => {
      const code = conceptCode(concept.id);
      const score = scoreFromWorks(concept.works_count);
      return {
        nodeId: nodeIds.get(code),
        citedByCount: Number(concept.cited_by_count || 0),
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
      null,
      row.citedByCount,
      row.score,
      row.label
    ]).map((row) => `(${row.map(sqlValue).join(",")})`).join(",");

    await execute(`
      INSERT INTO frontier_metric_snapshot
        (node_id, snapshot_date, paper_count_12m, paper_growth_12m, citation_velocity, frontier_score, frontier_label)
      VALUES ${values}
      ON DUPLICATE KEY UPDATE
        citation_velocity = VALUES(citation_velocity),
        frontier_score = GREATEST(frontier_score, VALUES(frontier_score)),
        frontier_label = VALUES(frontier_label)
    `);
  }
}

async function importConceptBatch(concepts) {
  await insertNodes(concepts);
  const codes = concepts.map((concept) => conceptCode(concept.id));
  const nodeIds = await getNodeIds(codes);
  await insertSources(concepts);
  const documentIds = await getDocumentIds(codes);
  await insertEvidence(concepts, nodeIds, documentIds);
  await insertFrontier(concepts, nodeIds);
}

async function rebuildStats() {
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
  let cursor = "*";
  let page = 0;
  let totalPages = configuredPages || null;

  while (cursor && (!totalPages || page < totalPages)) {
    page += 1;
    const url = `${OPENALEX}/concepts?per-page=${perPage}&cursor=${encodeURIComponent(cursor)}&select=id,display_name,level,description,works_count,cited_by_count,updated_date`;
    const data = await fetchJson(url);
    if (!totalPages) totalPages = Math.ceil(data.meta.count / perPage);
    if (!data.results?.length) break;

    await importConceptBatch(data.results);
    cursor = data.meta.next_cursor;
    console.log(`Imported OpenAlex concepts cursor page ${page}/${totalPages}; total=${data.meta.count}`);
  }

  await rebuildStats();
  console.log(`Done. Snapshot date: ${snapshotDate}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
