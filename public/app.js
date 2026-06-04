const state = {
  selectedNodeId: null
};

const treeEl = document.querySelector("#tree");
const detailEl = document.querySelector("#detail");
const statsEl = document.querySelector("#stats");
const metaLine = document.querySelector("#metaLine");
const searchInput = document.querySelector("#searchInput");
const ideaInput = document.querySelector("#ideaInput");
const ideaResult = document.querySelector("#ideaResult");

function appBasePath() {
  return window.location.pathname === "/tree" || window.location.pathname.startsWith("/tree/")
    ? "/tree"
    : "";
}

async function api(path, options) {
  const response = await fetch(`${appBasePath()}${path}`, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "request failed");
  return data;
}

function formatNumber(value) {
  return new Intl.NumberFormat("zh-CN").format(value || 0);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function scoreBadge(row) {
  const label = row.frontierLabel || "unknown";
  const score = row.frontierScore == null ? "-" : Number(row.frontierScore).toFixed(1);
  return `<span class="badge ${label}">${label} ${score}</span>`;
}

function renderStats(data) {
  const overview = data.overview || {};
  const stats = [
    ["节点", overview.nodes],
    ["关系", overview.relations],
    ["证据", overview.evidence],
    ["来源文档", overview.documents],
    ["前沿快照", overview.frontierSnapshots]
  ];

  statsEl.innerHTML = stats.map(([label, value]) => `
    <div class="stat">
      <strong>${formatNumber(value)}</strong>
      <span>${label}</span>
    </div>
  `).join("");

  const levelText = (data.levels || []).map((row) => `L${row.level}: ${formatNumber(row.nodes)}`).join(" / ");
  metaLine.textContent = `${levelText || "暂无层级统计"}，最新快照 ${overview.latestSnapshot || "暂无"}`;
}

function nodeRow(row) {
  return `
    <div class="tree-node" data-node-id="${row.nodeId}">
      <button class="twisty" data-action="expand" title="展开">${row.childCount ? "▸" : ""}</button>
      <div class="node-main" data-action="select">
        <div class="node-name">${escapeHtml(row.name)}</div>
        <div class="node-meta">L${row.level} · 子节点 ${formatNumber(row.childCount)} · 近一年论文 ${formatNumber(row.paperCount12m)} · 已导入 ${formatNumber(row.importedWorks)}</div>
      </div>
      ${scoreBadge(row)}
    </div>
    <div class="children" data-children-for="${row.nodeId}" hidden></div>
  `;
}

async function loadTree(parentId, container = treeEl) {
  container.innerHTML = "<div class='detail-empty'>加载中...</div>";
  const data = await api(`/api/tree${parentId ? `?parent_id=${parentId}` : ""}`);
  container.innerHTML = data.rows.length
    ? data.rows.map(nodeRow).join("")
    : "<div class='detail-empty'>没有子节点</div>";
}

async function loadNode(nodeId) {
  state.selectedNodeId = nodeId;
  detailEl.innerHTML = "<div class='detail-empty'>加载节点详情...</div>";
  const [data, worksData] = await Promise.all([
    api(`/api/node/${nodeId}`),
    api(`/api/node/${nodeId}/works?limit=10`)
  ]);
  const node = data.node;
  if (!node) {
    detailEl.innerHTML = "<div class='detail-empty'>没有找到节点</div>";
    return;
  }

  detailEl.innerHTML = `
    <div class="detail-heading">
      <div>
        <h3>${escapeHtml(node.name)}</h3>
        <p>${escapeHtml(node.description || "暂无描述")}</p>
      </div>
      ${scoreBadge(node)}
    </div>
    <div class="section">
      <h3>指标</h3>
      <div class="list-row"><span>层级</span><strong>L${node.level}</strong></div>
      <div class="list-row"><span>OpenAlex 总项目量</span><strong>${formatNumber(node.totalWorks)}</strong></div>
      <div class="list-row"><span>本地已导入论文</span><strong>${formatNumber(node.importedWorks)}</strong></div>
      <div class="list-row"><span>近一年论文量</span><strong>${formatNumber(node.paperCount12m)}</strong></div>
      <div class="list-row"><span>论文增长率</span><strong>${node.paperGrowth12m ?? "-"}</strong></div>
      <div class="list-row"><span>引用速度</span><strong>${node.citationVelocity ?? "-"}</strong></div>
    </div>
    <div class="section">
      <h3>子节点</h3>
      ${(data.children || []).slice(0, 20).map((child) => `
        <div class="list-row">
          <button data-open-node="${child.nodeId}">${escapeHtml(child.name)}</button>
          ${scoreBadge(child)}
        </div>
      `).join("") || "<p class='detail-empty'>暂无子节点</p>"}
    </div>
    <div class="section">
      <h3>关系</h3>
      ${(data.relations || []).map((rel) => `
        <div class="list-row">
          <span>${escapeHtml(rel.relationType)}: ${escapeHtml(rel.name)}</span>
          <small>${Number(rel.confidence).toFixed(2)}</small>
        </div>
      `).join("") || "<p class='detail-empty'>暂无关系</p>"}
    </div>
    <div class="section">
      <h3>真实论文项目</h3>
      ${(worksData.rows || []).map((work) => `
        <div class="paper-row">
          <a href="${escapeHtml(work.url || "#")}" target="_blank" rel="noreferrer">${escapeHtml(work.title)}</a>
          <small>${escapeHtml(work.venue || "Unknown venue")} · ${work.publishedYear || "-"} · 引用 ${formatNumber(work.citationCount)}</small>
        </div>
      `).join("") || "<p class='detail-empty'>这个节点还没有导入论文项目，可用 npm run data:works 扩展。</p>"}
    </div>
    <div class="section">
      <h3>证据来源</h3>
      ${(data.evidence || []).map((item) => `
        <div class="list-row">
          <span>${item.url ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">${escapeHtml(item.title)}</a>` : escapeHtml(item.title)}</span>
          <small>${item.sourceType} ${item.publishedYear || ""}</small>
        </div>
      `).join("") || "<p class='detail-empty'>暂无证据来源</p>"}
    </div>
  `;
}

async function search() {
  const q = searchInput.value.trim();
  if (!q) return loadTree();
  treeEl.innerHTML = "<div class='detail-empty'>搜索中...</div>";
  const data = await api(`/api/search?q=${encodeURIComponent(q)}`);
  treeEl.innerHTML = data.rows.length
    ? data.rows.map((row) => nodeRow({ ...row, childCount: 0, paperCount12m: row.paperCount12m || 0, importedWorks: row.importedWorks || 0 })).join("")
    : "<div class='detail-empty'>没有搜索结果</div>";
}

async function doit() {
  const idea = ideaInput.value.trim();
  if (!idea) return;
  ideaResult.innerHTML = "<div class='detail-empty'>正在建立知识图谱树...</div>";
  const data = await api("/api/doit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idea })
  });

  ideaResult.innerHTML = `
    <p class="detail-empty">Job #${data.jobId} · ${data.nodes.length} 个候选知识点</p>
    ${data.nodes.map((node) => `
      <div class="idea-card">
        <button data-open-node="${node.nodeId}">${escapeHtml(node.name)}</button>
        <small>L${node.level} · ${escapeHtml(node.role)} · ${escapeHtml(node.explanation)}</small>
      </div>
    `).join("")}
  `;
}

treeEl.addEventListener("click", async (event) => {
  const row = event.target.closest(".tree-node");
  if (!row) return;
  const nodeId = Number(row.dataset.nodeId);
  if (event.target.closest("[data-action='expand']")) {
    const container = document.querySelector(`[data-children-for="${nodeId}"]`);
    if (!container) return;
    if (container.hidden) {
      container.hidden = false;
      await loadTree(nodeId, container);
      event.target.textContent = "▾";
    } else {
      container.hidden = true;
      event.target.textContent = "▸";
    }
  } else {
    await loadNode(nodeId);
  }
});

document.body.addEventListener("click", async (event) => {
  const openNode = event.target.closest("[data-open-node]");
  if (openNode) await loadNode(Number(openNode.dataset.openNode));
});

document.querySelector("#reloadTree").addEventListener("click", () => loadTree());
document.querySelector("#searchButton").addEventListener("click", search);
document.querySelector("#doitButton").addEventListener("click", doit);
searchInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") search();
});

Promise.all([api("/api/stats").then(renderStats), loadTree()]).catch((error) => {
  metaLine.textContent = error.message;
  treeEl.innerHTML = `<div class='detail-empty'>${error.message}</div>`;
});
