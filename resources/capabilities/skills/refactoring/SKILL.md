---
name: refactoring
description: "在保持已确认行为的前提下改善代码结构。 重复逻辑、职责混杂或维护成本阻碍工作时。"
---

# 代码重构

重复逻辑、职责混杂或维护成本阻碍工作时。

## 操作方法

1. 确认需要保持的业务行为、接口和历史兼容要求。
2. 建立有意义的行为检查，找出重复职责和依赖问题。
3. 分步替换实现，持续检查原行为与状态恢复。
4. 移除被替代的代码、资源与入口，再核对构建和主要任务。

## 实施要点

- 先锁定应保留的外部行为与数据格式，测试从行为契约而非新实现推导。
- 逐步替换并检查调用方，删除确认废弃的实现和资源；不要把必要兼容代码误当作残留。

## 按需资料

根据当前任务读取相关指南、模板或脚本，优先复用项目和 CLI 已有的成熟能力。模板仅在需要独立产物时使用；辅助脚本沿用实际运行环境和本次任务范围。

- [工程实施指南](../../plugins/software-engineering/references/implementation.md)
- [改动影响记录模板](../../plugins/software-engineering/assets/change-map.md)
- [工作区清单脚本](../../plugins/software-engineering/scripts/workspace_inventory.mjs)

## 完成前核对

- 变化可说明其维护收益。
- 对外行为和用户数据保持约定。
- 旧实现及资源没有继续承担隐含职责。

## 交付

结构改进、兼容结果与清理记录。

## 使用示例

提取工作台与应用共用组件，保持交互一比一。

## 外部参考

- [Martin Fowler 重构目录](https://refactoring.com/catalog/)：为具体代码结构问题查阅适用的重构手法。
- [Practical Test Pyramid 测试分层](https://martinfowler.com/articles/practical-test-pyramid.html)：选择能独立核对行为的测试层与覆盖方式。
