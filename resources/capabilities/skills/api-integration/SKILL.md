---
name: api-integration
description: "依据真实文档接入外部接口与回调。 新增服务集成或接口行为变化时。"
---

# 接口与服务接入

新增服务集成或接口行为变化时。

## 操作方法

1. 核实实际平台、地区、版本、实例地址和官方接口契约。
2. 明确身份、权限、数据范围和凭据保存方式，复用已有连接。
3. 实现超时、限流、分页、回调验证与重复请求处理。
4. 用实际授权范围验证请求和失败恢复，保留外部服务限制。

## 实施要点

- 从实际协议或当前官方文档核对请求、响应、错误、分页与限额，不能凭品牌推断兼容。
- 重试只用于可安全重放的操作；写入需要现有幂等机制或明确的结果核对。

## 按需资料

根据当前任务读取相关指南、模板或脚本，优先复用项目和 CLI 已有的成熟能力。模板仅在需要独立产物时使用；辅助脚本沿用实际运行环境和本次任务范围。

- [工程实施指南](../../plugins/software-engineering/references/implementation.md)
- [改动影响记录模板](../../plugins/software-engineering/assets/change-map.md)
- [工作区清单脚本](../../plugins/software-engineering/scripts/workspace_inventory.mjs)

## 完成前核对

- 没有将普通网页地址当作可调用接口。
- 国内外或自建实例的账号体系没有混用。
- 连接成功与具体操作授权分别判断。

## 交付

接口接入、配置与实际调用结果。

## 使用示例

为云端服务与自建实例分别配置认证和 API 地址。

## 外部参考

- [RFC 9110 HTTP 语义](https://www.rfc-editor.org/rfc/rfc9110.html)：核对请求方法、状态码和资源语义。
- [RFC 9700 OAuth 安全实践](https://www.rfc-editor.org/rfc/rfc9700.html)：涉及 OAuth 时核对授权流程和客户端安全。
- [OpenAPI 规范](https://spec.openapis.org/oas/latest.html)：对照接口实际声明的规范版本核对契约。
