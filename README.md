# 全球科学知识图谱 MVP

这个工作区包含一个 MySQL 科学知识图谱 MVP：

- `global_science_kg_schema.sql`: MySQL schema
- `scripts/start-local-mysql.sh`: 在工作区启动独立 MySQL 实例并建库
- `scripts/import-openalex-concepts-bulk.mjs`: 从 OpenAlex 批量导入全量科学 concepts
- `science-kg-app/server.mjs`: 查询 API 和静态网页服务
- `public/`: 科学树查询页面

## 启动

```bash
chmod +x scripts/start-local-mysql.sh
npm run db:start
npm run data:concepts
npm run data:topics
npm run data:works
npm run data:rebuild
npm start
```

页面地址：

```text
http://localhost:8787
```

## 数据说明

首批真实数据来自 OpenAlex：

- 概念树：`https://api.openalex.org/concepts`
- 四级科学树：`https://api.openalex.org/topics`
- 论文前沿信号：概念的近年 `counts_by_year`
- 论文规模：`works_count`
- 引用规模：`cited_by_count`

OpenAlex 概念分类约 65,000 个，不是几千万个。几千万规模来自论文/研究成果层，例如 OpenAlex works 最近一年分组接口返回超过 31,000,000 条记录规模。后续可以继续增加 `work_node` 或 `source_document` 的大规模异步导入。

## 测试

服务启动后运行：

```bash
npm test
```

测试会检查：

- MySQL 中真实节点、关系、证据数量
- 四级科学树根节点
- 搜索接口
- `doit` 中文构想接口
- 已导入论文项目的分页接口
