---
name: backend-development
description: "实现服务接口、业务处理与可靠的数据流。 实现服务、后台任务或业务接口时。"
---

# 服务端开发

实现服务、后台任务或业务接口时。

## 操作方法

1. 读服务入口、存储和现有接口，确定业务规则与数据归属。
2. 实现输入校验、权限、错误语义与必要的并发或事务边界。
3. 以实际请求验证主路径、重复请求、边界输入与持久化。
4. 核对启动、退出、日志和恢复方式，整理可运行入口。

## 实施要点

- 服务端负责实际输入、身份与资源范围校验；客户端禁用按钮不是权限控制。
- 写入明确事务与幂等边界，异步任务的已接收、进行中和已完成分别表达。

## 按需资料

根据当前任务读取相关指南、模板或脚本，优先复用项目和 CLI 已有的成熟能力。模板仅在需要独立产物时使用；辅助脚本沿用实际运行环境和本次任务范围。

- [工程实施指南](../../plugins/software-engineering/references/implementation.md)
- [改动影响记录模板](../../plugins/software-engineering/assets/change-map.md)
- [工作区清单脚本](../../plugins/software-engineering/scripts/workspace_inventory.mjs)

## 完成前核对

- 业务约束由服务实际执行。
- 错误响应、重复操作和部分失败可预测。
- 重开后数据与关系保持正确。

## 交付

服务接口、业务实现与实际请求验证。

## 使用示例

实现课程、学员和逐人作业提交的关联与评阅。

## 外部参考

- [RFC 9110 HTTP 语义](https://www.rfc-editor.org/rfc/rfc9110.html)：核对请求方法、状态码和资源语义。
- [OWASP API 安全风险](https://owasp.org/projects/api-security-project)：检查 API 的身份、对象权限和资源边界。
