import assert from "node:assert/strict";
import test from "node:test";
import { execute } from "../science-kg-app/db.mjs";

const baseUrl = process.env.TEST_BASE_URL || "http://127.0.0.1:8787";

async function getJson(path) {
  const response = await fetch(`${baseUrl}${path}`);
  assert.equal(response.status, 200, `${path} should return HTTP 200`);
  return await response.json();
}

test("database contains the science tree and OpenAlex evidence", async () => {
  const output = await execute(`
    SELECT
      (SELECT COUNT(*) FROM knowledge_node) AS nodes,
      (SELECT COUNT(*) FROM knowledge_relation) AS relations,
      (SELECT COUNT(*) FROM source_document) AS documents,
      (SELECT COUNT(*) FROM node_evidence) AS evidence,
      (SELECT COUNT(*) FROM knowledge_node WHERE parent_id IS NOT NULL) AS child_nodes
  `);
  const [nodes, relations, documents, evidence, childNodes] = output.trim().split("\t").map(Number);
  assert.ok(nodes >= 69000, `expected at least 69000 nodes after full concept import, got ${nodes}`);
  assert.ok(relations >= 4000, `expected at least 4000 relations, got ${relations}`);
  assert.ok(documents >= 8000, `expected at least 8000 source documents, got ${documents}`);
  assert.ok(evidence >= 8000, `expected at least 8000 evidence links, got ${evidence}`);
  assert.ok(childNodes >= 4000, `expected a populated hierarchy, got ${childNodes} child nodes`);
});

test("database contains the full OpenAlex concept layer", async () => {
  const output = await execute(`
    SELECT
      (SELECT COUNT(*) FROM knowledge_node WHERE code REGEXP '^C[0-9]+$') AS concepts,
      (SELECT COUNT(*) FROM knowledge_node WHERE code REGEXP '^T[0-9]+$') AS topics,
      (SELECT COUNT(*) FROM source_document WHERE source_type = 'webpage') AS source_pages
  `);
  const [concepts, topics, sourcePages] = output.trim().split("\t").map(Number);
  assert.ok(concepts >= 65000, `expected at least 65000 OpenAlex concepts, got ${concepts}`);
  assert.ok(topics >= 4500, `expected at least 4500 OpenAlex topics, got ${topics}`);
  assert.ok(sourcePages >= 69000, `expected source pages for concepts and topics, got ${sourcePages}`);
});

test("stats API returns hierarchy counts", async () => {
  const data = await getJson("/api/stats");
  assert.ok(data.overview.nodes >= 8000);
  assert.ok(data.overview.relations >= 4000);
  assert.equal(data.levels.length, 4);
});

test("root page serves HTML rather than serialized buffers", async () => {
  const response = await fetch(`${baseUrl}/`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /text\/html/);
  assert.match(response.headers.get("cache-control") || "", /no-store/);
  const html = await response.text();
  assert.match(html, /全球科学知识树/);
  assert.doesNotMatch(html.slice(0, 200), /"type":"Buffer"/);
});

test("tree API returns expandable root domains", async () => {
  const data = await getJson("/api/tree");
  const names = data.rows.map((row) => row.name);
  assert.deepEqual(names.sort(), ["Health Sciences", "Life Sciences", "Physical Sciences", "Social Sciences"].sort());
  assert.ok(data.rows.every((row) => row.childCount > 0));
});

test("search API can find neural network topics", async () => {
  const data = await getJson("/api/search?q=neural");
  assert.ok(data.rows.some((row) => /neural/i.test(row.name) || /neural/i.test(row.description || "")));
});

test("doit API creates a graph job for a Chinese idea", async () => {
  const response = await fetch(`${baseUrl}/api/doit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idea: "用图神经网络设计新型固态电池材料" })
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.ok(data.jobId > 0);
  assert.ok(data.nodes.length > 0);
  assert.ok(data.nodes.some((node) => /neural|battery|material|graph/i.test(node.name)));
});

test("works API returns paginated paper rows when works are imported", async () => {
  const out = await execute(`
    SELECT e.node_id
    FROM node_evidence e
    JOIN source_document d ON d.document_id = e.document_id
    WHERE d.source_type = 'paper'
    GROUP BY e.node_id
    ORDER BY COUNT(*) DESC
    LIMIT 1
  `);
  const nodeId = Number(out.trim());
  assert.ok(nodeId > 0, "expected at least one node with imported paper works; run npm run data:works");
  const data = await getJson(`/api/node/${nodeId}/works?limit=5`);
  assert.ok(data.total >= data.rows.length);
  assert.ok(data.rows.length > 0);
  assert.ok(data.rows[0].title);
});
