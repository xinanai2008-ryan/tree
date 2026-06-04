import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "./config.mjs";
import { execute, queryJson, oneJson, sqlValue } from "./db.mjs";

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

function send(res, statusCode, body, contentType = "application/json; charset=utf-8") {
  res.writeHead(statusCode, {
    "Content-Type": contentType,
    "Cache-Control": "no-store"
  });
  if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
    res.end(body);
  } else {
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  }
}

async function parseBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function likePattern(value) {
  return `%${String(value || "").trim().replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
}

function tokenizeIdea(text) {
  const raw = String(text || "");
  const expansions = [
    ["图", "graph"],
    ["神经", "neural"],
    ["网络", "network"],
    ["机器学习", "machine learning"],
    ["人工智能", "artificial intelligence"],
    ["固态", "solid state"],
    ["电池", "battery"],
    ["材料", "material"],
    ["化学", "chemistry"],
    ["物理", "physics"],
    ["生物", "biology"],
    ["医学", "medicine"],
    ["能源", "energy"],
    ["机器人", "robotics"],
    ["基因", "gene"],
    ["蛋白", "protein"],
    ["量子", "quantum"],
    ["芯片", "semiconductor"]
  ];

  const expanded = expansions
    .filter(([zh]) => raw.includes(zh))
    .map(([, en]) => en);

  const latinTokens = String(text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length >= 3)
    .slice(0, 16);

  return [...new Set([...latinTokens, ...expanded])];
}

async function apiStats(res) {
  const overview = await oneJson(`
    SELECT JSON_OBJECT(
      'nodes', (SELECT COUNT(*) FROM knowledge_node),
      'relations', (SELECT COUNT(*) FROM knowledge_relation),
      'documents', (SELECT COUNT(*) FROM source_document),
      'evidence', (SELECT COUNT(*) FROM node_evidence),
      'frontierSnapshots', (SELECT COUNT(*) FROM frontier_metric_snapshot),
      'latestSnapshot', (SELECT MAX(snapshot_date) FROM frontier_metric_snapshot)
    ) AS row_json
  `);

  const levels = await queryJson(`
    SELECT JSON_OBJECT(
      'level', level,
      'nodes', COUNT(*)
    ) AS row_json
    FROM knowledge_node
    GROUP BY level
    ORDER BY level
  `);

  const topFrontier = await queryJson(`
    SELECT JSON_OBJECT(
      'nodeId', n.node_id,
      'name', n.canonical_name,
      'level', n.level,
      'score', f.frontier_score,
      'label', f.frontier_label,
      'papers12m', f.paper_count_12m
    ) AS row_json
    FROM frontier_metric_snapshot f
    JOIN knowledge_node n ON n.node_id = f.node_id
    WHERE f.snapshot_date = (SELECT MAX(snapshot_date) FROM frontier_metric_snapshot)
    ORDER BY f.frontier_score DESC, f.paper_count_12m DESC
    LIMIT 20
  `);

  send(res, 200, { overview, levels, topFrontier });
}

async function apiTree(reqUrl, res) {
  const parentId = reqUrl.searchParams.get("parent_id");
  const parentCondition = parentId
    ? "n.parent_id = ?"
    : "n.parent_id IS NULL AND EXISTS (SELECT 1 FROM knowledge_node c WHERE c.parent_id = n.node_id)";
  const params = parentId ? [Number(parentId)] : [];

  const rows = await queryJson(`
    SELECT JSON_OBJECT(
      'nodeId', n.node_id,
      'name', n.canonical_name,
      'level', n.level,
      'description', n.description,
      'childCount', (SELECT COUNT(*) FROM knowledge_node c WHERE c.parent_id = n.node_id),
      'frontierScore', f.frontier_score,
      'frontierLabel', f.frontier_label,
      'paperCount12m', f.paper_count_12m,
      'worksCount', MAX(CASE WHEN d.source_type = 'webpage' THEN d.citation_count ELSE NULL END),
      'importedWorks', SUM(CASE WHEN d.source_type = 'paper' THEN 1 ELSE 0 END)
    ) AS row_json
    FROM knowledge_node n
    LEFT JOIN frontier_metric_snapshot f
      ON f.node_id = n.node_id
      AND f.snapshot_date = (SELECT MAX(snapshot_date) FROM frontier_metric_snapshot)
    LEFT JOIN node_evidence e ON e.node_id = n.node_id
    LEFT JOIN source_document d ON d.document_id = e.document_id
    WHERE ${parentCondition}
    GROUP BY n.node_id, n.canonical_name, n.level, n.description, f.frontier_score, f.frontier_label, f.paper_count_12m
    ORDER BY n.level, f.frontier_score DESC, n.canonical_name
    LIMIT 500
  `, params);

  send(res, 200, { rows });
}

async function apiSearch(reqUrl, res) {
  const q = (reqUrl.searchParams.get("q") || "").trim();
  if (!q) return send(res, 200, { rows: [] });

  const rows = await queryJson(`
    SELECT JSON_OBJECT(
      'nodeId', n.node_id,
      'name', n.canonical_name,
      'level', n.level,
      'description', n.description,
      'frontierScore', f.frontier_score,
      'frontierLabel', f.frontier_label,
      'paperCount12m', f.paper_count_12m,
      'importedWorks', (
        SELECT COUNT(*)
        FROM node_evidence e
        JOIN source_document d ON d.document_id = e.document_id
        WHERE e.node_id = n.node_id AND d.source_type = 'paper'
      )
    ) AS row_json
    FROM knowledge_node n
    LEFT JOIN frontier_metric_snapshot f
      ON f.node_id = n.node_id
      AND f.snapshot_date = (SELECT MAX(snapshot_date) FROM frontier_metric_snapshot)
    WHERE n.canonical_name LIKE ? OR n.description LIKE ?
    ORDER BY f.frontier_score DESC, n.level, n.canonical_name
    LIMIT 100
  `, [likePattern(q), likePattern(q)]);

  send(res, 200, { rows });
}

async function apiNode(nodeId, res) {
  const node = await oneJson(`
    SELECT JSON_OBJECT(
      'nodeId', n.node_id,
      'name', n.canonical_name,
      'level', n.level,
      'code', n.code,
      'description', n.description,
      'frontierScore', f.frontier_score,
      'frontierLabel', f.frontier_label,
      'paperCount12m', f.paper_count_12m,
      'paperGrowth12m', f.paper_growth_12m,
      'citationVelocity', f.citation_velocity,
      'totalWorks', (
        SELECT MAX(d.citation_count)
        FROM node_evidence e
        JOIN source_document d ON d.document_id = e.document_id
        WHERE e.node_id = n.node_id AND d.source_type = 'webpage'
      ),
      'importedWorks', (
        SELECT COUNT(*)
        FROM node_evidence e
        JOIN source_document d ON d.document_id = e.document_id
        WHERE e.node_id = n.node_id AND d.source_type = 'paper'
      )
    ) AS row_json
    FROM knowledge_node n
    LEFT JOIN frontier_metric_snapshot f
      ON f.node_id = n.node_id
      AND f.snapshot_date = (SELECT MAX(snapshot_date) FROM frontier_metric_snapshot)
    WHERE n.node_id = ?
  `, [nodeId]);

  const children = await queryJson(`
    SELECT JSON_OBJECT(
      'nodeId', n.node_id,
      'name', n.canonical_name,
      'level', n.level,
      'frontierScore', f.frontier_score,
      'frontierLabel', f.frontier_label,
      'childCount', (SELECT COUNT(*) FROM knowledge_node c WHERE c.parent_id = n.node_id)
    ) AS row_json
    FROM knowledge_node n
    LEFT JOIN frontier_metric_snapshot f
      ON f.node_id = n.node_id
      AND f.snapshot_date = (SELECT MAX(snapshot_date) FROM frontier_metric_snapshot)
    WHERE n.parent_id = ?
    ORDER BY f.frontier_score DESC, n.canonical_name
    LIMIT 200
  `, [nodeId]);

  const relations = await queryJson(`
    SELECT JSON_OBJECT(
      'relationType', r.relation_type,
      'nodeId', target.node_id,
      'name', target.canonical_name,
      'level', target.level,
      'weight', r.weight,
      'confidence', r.confidence
    ) AS row_json
    FROM knowledge_relation r
    JOIN knowledge_node target ON target.node_id = r.to_node_id
    WHERE r.from_node_id = ?
    ORDER BY r.weight DESC, r.confidence DESC
    LIMIT 100
  `, [nodeId]);

  const evidence = await queryJson(`
    SELECT JSON_OBJECT(
      'type', e.evidence_type,
      'title', d.title,
      'sourceType', d.source_type,
      'url', d.url,
      'publishedYear', d.published_year,
      'relevance', e.relevance_score
    ) AS row_json
    FROM node_evidence e
    JOIN source_document d ON d.document_id = e.document_id
    WHERE e.node_id = ?
    ORDER BY e.relevance_score DESC
    LIMIT 20
  `, [nodeId]);

  send(res, 200, { node, children, relations, evidence });
}

async function apiNodeWorks(reqUrl, nodeId, res) {
  const limit = Math.min(100, Math.max(1, Number(reqUrl.searchParams.get("limit") || 30)));
  const offset = Math.max(0, Number(reqUrl.searchParams.get("offset") || 0));
  const total = await oneJson(`
    SELECT JSON_OBJECT('count', COUNT(*)) AS row_json
    FROM node_evidence e
    JOIN source_document d ON d.document_id = e.document_id
    WHERE e.node_id = ? AND d.source_type = 'paper'
  `, [nodeId]);

  const rows = await queryJson(`
    SELECT JSON_OBJECT(
      'documentId', d.document_id,
      'externalId', d.external_id,
      'title', d.title,
      'venue', d.venue,
      'publisher', d.publisher,
      'doi', d.doi,
      'url', d.url,
      'publishedDate', d.published_date,
      'publishedYear', d.published_year,
      'citationCount', d.citation_count,
      'relevance', e.relevance_score
    ) AS row_json
    FROM node_evidence e
    JOIN source_document d ON d.document_id = e.document_id
    WHERE e.node_id = ? AND d.source_type = 'paper'
    ORDER BY d.citation_count DESC, d.published_year DESC, d.document_id DESC
    LIMIT ? OFFSET ?
  `, [nodeId, limit, offset]);

  send(res, 200, { total: total?.count || 0, limit, offset, rows });
}

async function apiDoit(req, res) {
  const body = await parseBody(req);
  const ideaText = String(body.idea || "").trim();
  if (!ideaText) return send(res, 400, { error: "idea is required" });

  const insertOut = await execute(`
    INSERT INTO idea_job (idea_text, status, started_at) VALUES (?, 'running', NOW());
    SELECT LAST_INSERT_ID();
  `, [ideaText]);
  const jobId = Number(insertOut.trim().split("\n").filter(Boolean).pop());
  const tokens = tokenizeIdea(ideaText);
  const patterns = tokens.length ? tokens.map(likePattern) : [likePattern(ideaText)];
  const predicates = patterns.map((pattern) => `(n.canonical_name LIKE ${sqlValue(pattern)} OR n.description LIKE ${sqlValue(pattern)})`);
  const matchCount = patterns
    .map((pattern) => `(n.canonical_name LIKE ${sqlValue(pattern)} OR n.description LIKE ${sqlValue(pattern)})`)
    .join(" + ");
  const matchScore = patterns
    .map((pattern) => `((n.canonical_name LIKE ${sqlValue(pattern)}) * 5 + (n.description LIKE ${sqlValue(pattern)}))`)
    .join(" + ");
  const minMatches = Math.min(2, patterns.length);

  const candidates = await queryJson(`
    SELECT JSON_OBJECT(
      'nodeId', ranked.node_id,
      'name', ranked.canonical_name,
      'level', ranked.level,
      'description', ranked.description,
      'frontierScore', ranked.frontier_score,
      'frontierLabel', ranked.frontier_label,
      'matchScore', ranked.match_score,
      'matchCount', ranked.match_count
    ) AS row_json
    FROM (
      SELECT
        n.node_id,
        n.canonical_name,
        n.level,
        n.description,
        COALESCE(f.frontier_score, 0) AS frontier_score,
        COALESCE(f.frontier_label, 'unknown') AS frontier_label,
        (${matchCount}) AS match_count,
        (${matchScore}) + (n.level = 4) * 2 + COALESCE(f.frontier_score, 0) / 50 AS match_score
      FROM knowledge_node n
      LEFT JOIN frontier_metric_snapshot f
        ON f.node_id = n.node_id
        AND f.snapshot_date = (SELECT MAX(snapshot_date) FROM frontier_metric_snapshot)
      WHERE ${predicates.join(" OR ")}
      HAVING match_count >= ${minMatches}
    ) ranked
    ORDER BY ranked.match_score DESC, ranked.frontier_score DESC, ranked.level DESC
    LIMIT 30
  `);

  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    const role = candidate.frontierScore >= 70 ? "frontier" : "required";
    await execute(`
      INSERT IGNORE INTO idea_graph_node
        (job_id, node_id, depth, role, relevance_score, frontier_score, explanation, display_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      jobId,
      candidate.nodeId,
      Math.min(candidate.level, 4),
      role,
      Math.max(0.1, 1 - i * 0.02),
      candidate.frontierScore,
      `Matched idea token against ${candidate.name}`,
      i
    ]);
  }

  await execute("UPDATE idea_job SET status = 'succeeded', finished_at = NOW() WHERE job_id = ?", [jobId]);

  const graphNodes = await queryJson(`
    SELECT JSON_OBJECT(
      'nodeId', n.node_id,
      'name', n.canonical_name,
      'level', n.level,
      'role', g.role,
      'frontierScore', g.frontier_score,
      'explanation', g.explanation
    ) AS row_json
    FROM idea_graph_node g
    JOIN knowledge_node n ON n.node_id = g.node_id
    WHERE g.job_id = ?
    ORDER BY g.display_order
  `, [jobId]);

  send(res, 200, { jobId, nodes: graphNodes, edges: [] });
}

async function serveStatic(reqUrl, res) {
  const pathname = reqUrl.pathname === "/" ? "/index.html" : reqUrl.pathname;
  const safePath = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "");
  const filePath = path.join(config.publicDir, safePath);
  const content = await fs.readFile(filePath);
  send(res, 200, content, mimeTypes[path.extname(filePath)] || "application/octet-stream");
}

function normalizeUrl(req) {
  const reqUrl = new URL(req.url, "http://localhost");
  if (
    config.basePath
    && (reqUrl.pathname === config.basePath || reqUrl.pathname.startsWith(`${config.basePath}/`))
  ) {
    reqUrl.pathname = reqUrl.pathname.slice(config.basePath.length) || "/";
  }
  return reqUrl;
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = normalizeUrl(req);
    if (req.method === "GET" && reqUrl.pathname === "/api/stats") return await apiStats(res);
    if (req.method === "GET" && reqUrl.pathname === "/api/tree") return await apiTree(reqUrl, res);
    if (req.method === "GET" && reqUrl.pathname === "/api/search") return await apiSearch(reqUrl, res);
    if (req.method === "GET" && /^\/api\/node\/\d+\/works$/.test(reqUrl.pathname)) {
      return await apiNodeWorks(reqUrl, Number(reqUrl.pathname.split("/")[3]), res);
    }
    if (req.method === "GET" && reqUrl.pathname.startsWith("/api/node/")) {
      return await apiNode(Number(reqUrl.pathname.split("/").pop()), res);
    }
    if (req.method === "POST" && reqUrl.pathname === "/api/doit") return await apiDoit(req, res);
    if (req.method === "GET") return await serveStatic(reqUrl, res);
    send(res, 405, { error: "Method not allowed" });
  } catch (error) {
    send(res, 500, { error: error.message });
  }
});

const port = Number(process.env.PORT || 8787);
server.listen(port, () => {
  console.log(`Science KG page: http://localhost:${port}`);
});
