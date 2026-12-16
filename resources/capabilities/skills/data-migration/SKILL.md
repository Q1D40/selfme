---
name: data-migration
description: "设计数据结构并处理已有记录的兼容与迁移。 字段、存储方式或版本发生变化时。"
---

# 数据与迁移

字段、存储方式或版本发生变化时。

## 操作方法

1. 检查真实字段、约束、关联和需要兼容的历史数据。
2. 确定迁移的版本边界、事务方式与失败恢复策略。
3. 验证正常旧数据、空数据、重复值和部分损坏的情况。
4. 迁移后重开核对记录数量、关联与关键行为，保留可追踪结果。

## 实施要点

- 在隔离副本验证旧格式到新格式的真实记录，保留关键关联和用户输入。
- 迁移失败保留可恢复现场；回退程序与回退已变更的数据是两回事，不用清空数据掩盖错误。

## 按需资料

根据当前任务读取相关指南、模板或脚本，优先复用项目和 CLI 已有的成熟能力。模板仅在需要独立产物时使用；辅助脚本沿用实际运行环境和本次任务范围。

- [工程实施指南](../../plugins/software-engineering/references/implementation.md)
- [改动影响记录模板](../../plugins/software-engineering/assets/change-map.md)
- [工作区清单脚本](../../plugins/software-engineering/scripts/workspace_inventory.mjs)

## 完成前核对

- 迁移不静默丢弃用户记录。
- 失败不会留下难以识别的半迁移状态。
- 重复启动迁移具有明确结果。

## 交付

迁移实现、兼容说明与数据检查。

## 使用示例

调整项目与对话关系后保留原目录、历史和归属。

## 外部参考

- [SQLite 表结构变更](https://www.sqlite.org/lang_altertable.html)：核对 SQLite 实际支持的变更及限制。
- [PostgreSQL 表结构变更](https://www.postgresql.org/docs/current/ddl-alter.html)：核对 PostgreSQL 约束、列和表结构调整。
