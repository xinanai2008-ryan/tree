import { execute, sqlValue } from "../science-kg-app/db.mjs";

const OPENALEX = "https://api.openalex.org";
const perNode = Number(process.env.OPENALEX_WORKS_PER_NODE || "25");
const maxNodes = Number(process.env.OPENALEX_WORK_NODE_LIMIT || "8");

function idPart(id) {
  return String(id || "").split("/").pop();
}

function chunk(items, size = 100) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

function openAlexFilterForCode(code) {
  if (/^T\d+$/.test(code)) return `topics.id:${code}`;
  if (/^C\d+$/.test(code)) return `concepts.id:${code}`;
  return null;
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${url}`);
  return await response.json();
}

function parseNodeRows(output) {
  return output.trim().split("\n").filter(Boolean).map((line) => {
    const [nodeId, code, name] = line.split("\t");
    return { nodeId: Number(nodeId), code, name };
  });
}

async function selectDefaultNodes() {
  const terms = [
    "%Graph Neural Networks%",
    "%Battery Materials%",
    "%Battery Technologies%",
    "%Solid-State%",
    "%Materials Characterization%"
  ];
  const out = await execute(`
    SELECT n.node_id, n.code, n.canonical_name
    FROM knowledge_node n
    LEFT JOIN frontier_metric_snapshot f
      ON f.node_id = n.node_id AND f.snapshot_date = (SELECT MAX(snapshot_date) FROM frontier_metric_snapshot)
    WHERE n.level = 4
      AND n.code REGEXP '^T[0-9]+$'
      AND (${terms.map((term) => `n.canonical_name LIKE ${sqlValue(term)} OR n.description LIKE ${sqlValue(term)}`).join(" OR ")})
    GROUP BY n.node_id, n.code, n.canonical_name
    ORDER BY MAX(COALESCE(f.frontier_score, 0)) DESC, n.canonical_name
    LIMIT ${maxNodes}
  `);
  const matched = parseNodeRows(out);
  if (matched.length >= maxNodes) return matched;

  const topOut = await execute(`
    SELECT n.node_id, n.code, n.canonical_name
    FROM knowledge_node n
    JOIN frontier_metric_snapshot f ON f.node_id = n.node_id
    WHERE n.level = 4
      AND n.code REGEXP '^T[0-9]+$'
      AND f.snapshot_date = (SELECT MAX(snapshot_date) FROM frontier_metric_snapshot)
      AND n.node_id NOT IN (${matched.length ? matched.map((row) => row.nodeId).join(",") : "0"})
    ORDER BY f.paper_count_12m DESC, f.frontier_score DESC
    LIMIT ${Math.max(0, maxNodes - matched.length)}
  `);
  return [...matched, ...parseNodeRows(topOut)];
}

async function selectNodes() {
  if (process.env.OPENALEX_WORK_NODE_IDS) {
    const ids = process.env.OPENALEX_WORK_NODE_IDS
      .split(",")
      .map((id) => Number(id.trim()))
      .filter(Boolean);
    const out = await execute(`
      SELECT node_id, code, canonical_name
      FROM knowledge_node
      WHERE node_id IN (${ids.join(",")})
      ORDER BY FIELD(node_id, ${ids.join(",")})
    `);
    return parseNodeRows(out);
  }

  if (process.env.OPENALEX_WORK_SEARCH) {
    const pattern = `%${process.env.OPENALEX_WORK_SEARCH}%`;
    const out = await execute(`
      SELECT node_id, code, canonical_name
      FROM knowledge_node
      WHERE code REGEXP '^[TC][0-9]+$'
        AND (canonical_name LIKE ? OR description LIKE ?)
      ORDER BY level DESC, canonical_name
      LIMIT ${maxNodes}
    `, [pattern, pattern]);
    return parseNodeRows(out);
  }

  return await selectDefaultNodes();
}

function workUrl(work) {
  return work.primary_location?.landing_page_url || work.doi || work.id;
}

function venueName(work) {
  return work.primary_location?.source?.display_name || null;
}

function publisherName(work) {
  return work.primary_location?.source?.host_organization_name || null;
}

async function insertWorksForNode(node, works) {
  if (!works.length) return 0;

  for (const part of chunk(works, 50)) {
    const values = part.map((work) => [
      "paper",
      idPart(work.id),
      work.display_name || "Untitled OpenAlex work",
      null,
      venueName(work),
      publisherName(work),
      work.doi || null,
      workUrl(work),
      work.publication_date || null,
      work.publication_year || null,
      work.cited_by_count || 0,
      "en"
    ]).map((row) => `(${row.map(sqlValue).join(",")})`).join(",");

    await execute(`
      INSERT INTO source_document
        (source_type, external_id, title, abstract, venue, publisher, doi, url, published_date, published_year, citation_count, language)
      VALUES ${values}
      ON DUPLICATE KEY UPDATE
        title = VALUES(title),
        venue = VALUES(venue),
        publisher = VALUES(publisher),
        doi = VALUES(doi),
        url = VALUES(url),
        published_date = VALUES(published_date),
        published_year = VALUES(published_year),
        citation_count = VALUES(citation_count),
        updated_at = CURRENT_TIMESTAMP
    `);

    const codes = part.map((work) => idPart(work.id));
    const out = await execute(`
      SELECT external_id, document_id
      FROM source_document
      WHERE source_type = 'paper' AND external_id IN (${codes.map(sqlValue).join(",")})
    `);
    const docIds = new Map(out.trim().split("\n").filter(Boolean).map((line) => {
      const [externalId, documentId] = line.split("\t");
      return [externalId, Number(documentId)];
    }));

    const evidenceRows = part
      .map((work, index) => ({
        documentId: docIds.get(idPart(work.id)),
        relevance: Math.max(0.1, 1 - index * 0.01),
        text: `OpenAlex work ${idPart(work.id)} linked to ${node.name}`
      }))
      .filter((row) => row.documentId);

    if (evidenceRows.length) {
      const evidenceValues = evidenceRows.map((row) => [
        node.nodeId,
        row.documentId,
        "mention",
        row.relevance,
        row.text
      ]).map((row) => `(${row.map(sqlValue).join(",")})`).join(",");

      await execute(`
        INSERT INTO node_evidence
          (node_id, document_id, evidence_type, relevance_score, extracted_text)
        VALUES ${evidenceValues}
        ON DUPLICATE KEY UPDATE
          relevance_score = GREATEST(relevance_score, VALUES(relevance_score)),
          extracted_text = VALUES(extracted_text)
      `);
    }
  }

  return works.length;
}

async function importNodeWorks(node) {
  const filter = openAlexFilterForCode(node.code);
  if (!filter) {
    console.log(`Skipped ${node.name}: unsupported code ${node.code}`);
    return 0;
  }

  const select = "id,display_name,publication_year,publication_date,cited_by_count,doi,primary_location";
  const url = `${OPENALEX}/works?filter=${encodeURIComponent(filter)}&per-page=${perNode}&sort=cited_by_count:desc&select=${select}`;
  const data = await fetchJson(url);
  const count = await insertWorksForNode(node, data.results || []);
  console.log(`Imported ${count} works for ${node.name} (${node.code}); OpenAlex total=${data.meta?.count ?? "unknown"}`);
  return count;
}

async function main() {
  const nodes = await selectNodes();
  let total = 0;
  for (const node of nodes) {
    total += await importNodeWorks(node);
  }
  console.log(`Done. Imported/linked ${total} real OpenAlex works across ${nodes.length} nodes.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
