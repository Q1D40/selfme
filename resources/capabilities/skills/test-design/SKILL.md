---
name: test-design
description: "为关键行为建立有意义的验证。 新增或改变行为，需要确认结果时。"
---

# 测试设计与执行

新增或改变行为，需要确认结果时。

## 操作方法

1. 从业务目标和实际风险选主路径与重要边界。
2. 选择合适的单元、接口或界面检查，准备隔离且可恢复的数据。
3. 实际执行检查，保留失败信息与环境条件。
4. 对新问题补充有意义的回归，分别记录通过、失败和未验证。

## 实施要点

- 围绕重要行为和失败后果选择测试层，优先能独立发现错误的断言。
- 异步和恢复用可控制的事件与真实持久数据验证；不要依赖固定等待制造通过。

## 按需资料

根据当前任务读取相关指南、模板或脚本，优先复用项目和 CLI 已有的成熟能力。模板仅在需要独立产物时使用；辅助脚本沿用实际运行环境和本次任务范围。

- [体验与交付验证指南](../../plugins/quality-delivery/references/verification.md)
- [验证路径样例](../../plugins/quality-delivery/assets/checks.csv)
- [交付文件校验脚本](../../plugins/quality-delivery/scripts/file_manifest.mjs)

## 完成前核对

- 测试核对行为，能发现错误实现。
- 测试资料不会污染用户项目。
- 通过范围与实际执行内容相符。

## 交付

测试实现、执行结果与覆盖边界。

## 使用示例

验证归档、恢复、中文搜索和跨对话接续。

## 外部参考

- [Node.js 内置测试运行器](https://nodejs.org/api/test.html)：编写和执行 Node 项目的实际行为测试。
- [Python unittest 测试框架](https://docs.python.org/3/library/unittest.html)：在 Python 项目中组织断言、夹具与测试。
- [Playwright 测试实践](https://playwright.dev/docs/best-practices)：组织稳定的 Web 定位、等待和隔离数据。
