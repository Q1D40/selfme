---
name: data-query
description: "按明确粒度、时间和分母汇总数据，核对关联关系与指标。 需要跨表查询、分组汇总或计算业务指标时。"
---

# 数据查询与统计

需要跨表查询、分组汇总或计算业务指标时。

## 操作方法

1. 明确指标的粒度、分子、分母、过滤条件、单位和时间范围。
2. 检查关联键的唯一性和缺失，确认一对一或一对多关系。
3. 使用实际可用的文件或只读数据库工具完成查询与汇总。
4. 以小样本和总量守恒核对，解释排除项与不确定性。

## 实施要点

- 为每个指标说明粒度、分母、过滤、时间与单位；多表关联先检查基数。
- 用独立样本核对聚合，不直接平均比例、不用 DISTINCT 掩盖 JOIN 重复。

## 按需资料

根据当前任务读取相关指南、模板或脚本，优先复用项目和 CLI 已有的成熟能力。模板仅在需要独立产物时使用；辅助脚本沿用实际运行环境和本次任务范围。

- [数据处理与指标指南](../../plugins/data-analysis/references/analysis.md)
- [订单核对示例数据](../../plugins/data-analysis/assets/orders.csv)
- [表格读取与分析脚本](../../plugins/data-analysis/scripts/table_profile.mjs)

## 完成前核对

- 关联没有重复计数，比例没有直接平均。
- 时间、币种和排除条件随结果说明。
- 实际查询保持授权范围，没有改变来源数据。

## 交付

可重现查询、指标结果与独立核对。

## 使用示例

按渠道统计已支付订单，退款和待支付分别呈现。

## 外部参考

- [SQLite SELECT 查询](https://www.sqlite.org/lang_select.html)：在 SQLite 中核对分组、关联与查询行为。
- [PostgreSQL SELECT 查询](https://www.postgresql.org/docs/current/sql-select.html)：在 PostgreSQL 中核对查询语义与结果粒度。
- [DuckDB CSV 数据读取](https://duckdb.org/docs/2.0/data/csv/overview)：使用 DuckDB 处理文件数据时核对读取方式。
