# 全球科学知识图谱 MySQL 数据库设计

## 目标

网页输入一个构想，点击 `doit` 后，系统生成一棵可解释的知识图谱树：

- 需要掌握哪些知识点
- 知识点之间有哪些先修、组成、应用、相似、证据关系
- 每个知识点当前是否属于世界科学研究前沿
- 结果可以追溯到论文、专利、基金、标准、数据集、教材等来源

核心原则：**知识分类树是一种视图，科学知识本身是图。**  
所以数据库同时保存：

- 1-4 级知识分类树
- 任意知识点之间的图关系
- 外部证据来源
- 前沿热度指标
- 用户构想到知识图谱的生成结果

## 层级定义

建议 1-4 级这样划分：

| level | 含义 | 示例 |
| --- | --- | --- |
| 1 | 大学科 | Natural Sciences, Engineering, Medicine |
| 2 | 学科门类 | Physics, Computer Science, Biology |
| 3 | 研究领域 | Condensed Matter Physics, Machine Learning |
| 4 | 知识主题/技术方向 | Graph Neural Networks, CRISPR Base Editing |

4 级以下如果未来要继续扩展，可以增加 `knowledge_node.level > 4`，不需要改主结构。

## 核心表

### `knowledge_node`

保存所有知识节点。几千万节点主要在这里。

关键字段：

- `node_id`: BIGINT 主键
- `level`: 1-4
- `parent_id`: 树状分类父节点
- `canonical_name`: 标准名称
- `description`: 简短解释
- `status`: active/deprecated/merged
- `source_confidence`: 来源可信度

### `knowledge_relation`

保存知识点之间的图关系。不要只依赖 parent-child。

关系类型建议：

- `is_a`: 是一种
- `part_of`: 属于/组成
- `requires`: 先修知识
- `enables`: 支撑某技术
- `applies_to`: 应用于
- `similar_to`: 相似
- `contrasts_with`: 对照
- `frontier_of`: 某前沿方向关联

### `taxonomy_closure`

保存树的闭包关系，便于快速查“某个一级学科下面所有 4 级节点”。  
因为深度只有 4，闭包表规模约为节点数的 1-4 倍，可接受。

### `source_document`

保存论文、专利、基金、标准、网页、教材、数据集等证据。

### `node_evidence`

连接知识节点和证据来源。一个知识点为什么存在、为什么被认为前沿，都要可追溯。

### `frontier_metric_snapshot`

按时间保存每个节点的前沿指标，例如：

- 近 12 个月论文数
- 高被引论文数
- 论文增长率
- 专利增长率
- 基金增长率
- 顶级会议/期刊出现次数
- 产业采用信号
- 综合前沿分数

### `node_level_stat_snapshot`

保存全局 1-4 级节点统计，例如每一级节点总数、活跃节点数、前沿节点数。  
前端首页或管理后台直接查这张表，不需要实时扫千万级节点。

### `taxonomy_stat_snapshot`

保存某个祖先学科下面的分层统计，例如：

- Physics 下面有多少 level 4 节点
- AI 下面有多少 frontier/rising 节点
- 某一级学科的平均前沿分数是多少

### `idea_job`

保存用户输入的一次构想，以及系统生成状态。

### `idea_graph_node` / `idea_graph_edge`

保存 `doit` 后生成的知识树/知识图谱结果。这样前端可以直接渲染，不必每次重新计算。

## 大规模设计建议

### ID

用 `BIGINT UNSIGNED`。几千万节点加上证据、关系，INT 不够从容。

### 索引

重点索引：

- `knowledge_node(level, parent_id)`
- `knowledge_node(canonical_name)`
- `knowledge_relation(from_node_id, relation_type)`
- `knowledge_relation(to_node_id, relation_type)`
- `taxonomy_closure(ancestor_id, depth)`
- `frontier_metric_snapshot(node_id, snapshot_date)`
- `idea_graph_node(job_id, depth)`

### 分区

几千万节点本身 MySQL 可以承受，真正大的通常是关系表和证据表。

建议：

- `knowledge_relation` 可按 `relation_type` 或 hash(`from_node_id`) 分区
- `source_document` 可按 `published_year` 分区
- `frontier_metric_snapshot` 可按 `snapshot_date` 年/月分区

### 文本检索

MySQL 可先用：

- `FULLTEXT(canonical_name, description)`
- `node_alias.alias`

后续如果要更强的语义搜索，可以保留 `node_embedding` 表，把向量检索迁到专用向量库或 MySQL HeatWave Vector Store，但主数据仍在 MySQL。

## 前沿判断模型

建议把“是否前沿”做成可解释分数，而不是布尔值。

`frontier_score` 可以由这些特征加权：

- `paper_growth_12m`
- `citation_velocity`
- `top_venue_count_12m`
- `patent_growth_24m`
- `grant_growth_24m`
- `industry_signal_score`
- `cross_discipline_score`
- `recency_score`

前端显示：

- 前沿强：`frontier_score >= 80`
- 上升中：`60 <= frontier_score < 80`
- 稳定成熟：`30 <= frontier_score < 60`
- 基础/经典：`frontier_score < 30`

## doit 查询流程

1. 保存用户构想到 `idea_job`
2. 对构想做关键词、实体、领域识别
3. 用 `knowledge_node`、`node_alias`、全文索引和向量检索召回候选节点
4. 通过 `knowledge_relation` 找先修、组成、应用、相邻前沿
5. 读取 `frontier_metric_snapshot` 给每个节点打前沿标签
6. 将结果写入 `idea_graph_node` 和 `idea_graph_edge`
7. 前端读取该 job 的图谱结果并渲染

## 推荐第一版 MVP 范围

先不要一次导入“全世界所有科学节点”。第一版建议：

- 建 1-4 级分类体系
- 选择 3-5 个大领域导入，例如 AI、生物医学、材料、能源、物理
- 建论文/专利/基金来源接口
- 先做 100 万级节点和 500 万级关系验证
- 再扩到千万级
